use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::providers::find_program;

pub(crate) const MEM_CLI: &str = "mango-mem";
pub(crate) const WIKI_CLI: &str = "mango-wiki";
pub(crate) const KNOWLEDGE_TOOLS: &[&str] = &[
    "knowledge_for",
    "knowledge_search",
    "knowledge_get",
    "knowledge_save",
];

const CLI_TIMEOUT: Duration = Duration::from_secs(30);
const OUTPUT_CAP: usize = 128 * 1024;
const READ_CAP: usize = 4 * 1024 * 1024;
const SUMMARY_KEYS: &[&str] = &["id", "description", "type", "paths", "scope", "match"];
const STDERR_TAIL: usize = 2 * 1024;

#[derive(Debug, Clone, Default)]
pub(crate) struct Clis {
    pub mem: Option<PathBuf>,
    pub wiki: Option<PathBuf>,
}

pub(crate) fn resolve_clis(env: &[(String, String)]) -> Clis {
    let path = env
        .iter()
        .find_map(|(key, value)| (key == "PATH").then_some(value.as_str()));
    Clis {
        mem: find_program(MEM_CLI, path),
        wiki: find_program(WIKI_CLI, path),
    }
}

fn missing_cli(cli: &str) -> String {
    format!("`{cli}` is not on the owner's login shell PATH; install mango-tools first")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ForArgs {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SearchArgs {
    pub query: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GetArgs {
    pub id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SaveArgs {
    pub kind: String,
    pub id: String,
    pub description: Option<String>,
    pub paths: Option<Vec<String>>,
    pub body: String,
    pub path: String,
}

fn checked_positional(kind: &str, value: &str) -> Result<String, String> {
    if value.starts_with('-') {
        return Err(format!("{kind} must not start with '-': {value:?}"));
    }
    Ok(value.to_owned())
}

fn checked_path(tool: &str, path: &str) -> Result<PathBuf, String> {
    let value = checked_positional("path", path)?;
    let candidate = PathBuf::from(&value);
    if !candidate.is_absolute() {
        return Err(format!(
            "{tool} needs an absolute project path, got {value:?}"
        ));
    }
    Ok(candidate)
}

pub(crate) fn with_default_path(input: &str, project: Option<&str>) -> Result<String, String> {
    let mut value: Value = serde_json::from_str(input)
        .map_err(|error| format!("invalid knowledge tool arguments: {error}"))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| "knowledge tool arguments must be an object".to_owned())?;
    let given = object
        .get("path")
        .and_then(Value::as_str)
        .is_some_and(|path| !path.trim().is_empty());
    if !given {
        let project = project.ok_or_else(|| {
            "pass `path`: this bot has no project folder to default to".to_owned()
        })?;
        object.insert("path".to_owned(), Value::String(project.to_owned()));
    }
    Ok(value.to_string())
}

fn child_cwd(path: &Path) -> PathBuf {
    let mut current = path.to_path_buf();
    loop {
        if current.is_dir() {
            return current;
        }
        if !current.pop() {
            return PathBuf::from("/");
        }
    }
}

pub(crate) fn parse_args<T: for<'de> Deserialize<'de>>(
    tool: &str,
    input: &str,
) -> Result<T, String> {
    serde_json::from_str(input).map_err(|error| format!("invalid arguments for {tool}: {error}"))
}

fn cap(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_owned();
    }
    let mut end = limit;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… ({} bytes truncated)", &text[..end], text.len() - end)
}

fn tail(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_owned();
    }
    let mut start = text.len() - limit;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{} ({} bytes truncated)", &text[start..], start)
}

async fn run_cli(
    program: &Path,
    args: &[String],
    env: &[(String, String)],
    cwd: &Path,
    stdin: Option<&str>,
    timeout: Duration,
) -> Result<String, String> {
    let name = program
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| program.display().to_string());
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .envs(env.iter().map(|(key, value)| (key, value)))
        .current_dir(cwd)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|error| format!("cannot start `{name}`: {error}"))?;
    if let Some(body) = stdin {
        let mut pipe = child
            .stdin
            .take()
            .ok_or_else(|| format!("cannot write to `{name}` stdin"))?;
        let body = body.to_owned();
        tokio::spawn(async move {
            let _ = pipe.write_all(body.as_bytes()).await;
            let _ = pipe.shutdown().await;
        });
    }
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let run = async move {
        let read_stdout = async {
            let mut buf = Vec::new();
            let _ = stdout.take(READ_CAP as u64).read_to_end(&mut buf).await;
            String::from_utf8_lossy(&buf).into_owned()
        };
        let read_stderr = async {
            let mut buf = Vec::new();
            let _ = stderr.take(READ_CAP as u64).read_to_end(&mut buf).await;
            String::from_utf8_lossy(&buf).into_owned()
        };
        let (out, err, status) = tokio::join!(read_stdout, read_stderr, child.wait());
        (out, err, status)
    };
    let (out, err, status) = match tokio::time::timeout(timeout, run).await {
        Ok(joined) => joined,
        Err(_) => {
            return Err(format!(
                "`{name}` did not finish within {}s",
                timeout.as_secs()
            ));
        }
    };
    let status = status.map_err(|error| format!("cannot read `{name}` status: {error}"))?;
    let stderr = tail(&err, STDERR_TAIL);
    if !status.success() {
        let code = status.code().map_or("signal".to_owned(), |c| c.to_string());
        let tail = stderr.trim();
        return Err(if tail.is_empty() {
            format!("`{name}` failed with exit {code}")
        } else {
            format!("`{name}` failed with exit {code}: {tail}")
        });
    }
    Ok(out.trim().to_owned())
}

async fn store_call(
    cli: &'static str,
    program: Option<&Path>,
    args: Vec<String>,
    env: &[(String, String)],
    cwd: &Path,
) -> Value {
    run_store(cli, program, &args, env, cwd, None, CLI_TIMEOUT).await
}

fn summary(value: Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(summary).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .filter(|(key, _)| SUMMARY_KEYS.contains(&key.as_str()))
                .collect(),
        ),
        other => other,
    }
}

fn entry(stdout: &str) -> Value {
    serde_json::from_str(stdout)
        .map(summary)
        .unwrap_or_else(|_| json!({ "raw": cap(stdout, OUTPUT_CAP) }))
}

async fn run_store(
    cli: &str,
    program: Option<&Path>,
    args: &[String],
    env: &[(String, String)],
    cwd: &Path,
    stdin: Option<&str>,
    timeout: Duration,
) -> Value {
    match program {
        None => json!({ "error": missing_cli(cli) }),
        Some(program) => match run_cli(program, args, env, cwd, stdin, timeout).await {
            Ok(stdout) => entry(&stdout),
            Err(error) => json!({ "error": error }),
        },
    }
}

pub(crate) async fn knowledge_for(
    clis: &Clis,
    env: &[(String, String)],
    args: &ForArgs,
) -> Result<String, String> {
    if clis.mem.is_none() && clis.wiki.is_none() {
        return Err(missing_cli(MEM_CLI));
    }
    let path = checked_path("knowledge_for", &args.path)?;
    let cwd = child_cwd(&path);
    let call_args = vec![
        "for".to_owned(),
        "--json".to_owned(),
        "--cwd".to_owned(),
        cwd.to_string_lossy().into_owned(),
        "--".to_owned(),
        path.to_string_lossy().into_owned(),
    ];
    let (mem, wiki) = tokio::join!(
        store_call(MEM_CLI, clis.mem.as_deref(), call_args.clone(), env, &cwd),
        store_call(WIKI_CLI, clis.wiki.as_deref(), call_args, env, &cwd)
    );
    let mut out = serde_json::Map::new();
    out.insert("memory".to_owned(), mem);
    out.insert("wiki".to_owned(), wiki);
    Ok(serde_json::to_string_pretty(&Value::Object(out)).unwrap())
}

pub(crate) async fn knowledge_search(
    clis: &Clis,
    env: &[(String, String)],
    args: &SearchArgs,
) -> Result<String, String> {
    if clis.mem.is_none() && clis.wiki.is_none() {
        return Err(missing_cli(MEM_CLI));
    }
    let project = checked_path("knowledge_search", &args.path)?;
    let query = checked_positional("query", &args.query)?;
    let cwd = child_cwd(&project);
    let call_args = vec![
        "search".to_owned(),
        "--json".to_owned(),
        "--project".to_owned(),
        project.to_string_lossy().into_owned(),
        "--".to_owned(),
        query,
    ];
    let (mem, wiki) = tokio::join!(
        store_call(MEM_CLI, clis.mem.as_deref(), call_args.clone(), env, &cwd),
        store_call(WIKI_CLI, clis.wiki.as_deref(), call_args, env, &cwd)
    );
    let mut out = serde_json::Map::new();
    out.insert("memory".to_owned(), mem);
    out.insert("wiki".to_owned(), wiki);
    Ok(serde_json::to_string_pretty(&Value::Object(out)).unwrap())
}

fn not_found(error: &str) -> bool {
    error.contains("not found:")
}

pub(crate) async fn knowledge_get(
    clis: &Clis,
    env: &[(String, String)],
    args: &GetArgs,
) -> Result<String, String> {
    let project = checked_path("knowledge_get", &args.path)?;
    let cwd = child_cwd(&project);
    let (store, id) = match args.id.split_once(':') {
        Some(("memory", id)) => ("memory", id.to_owned()),
        Some(("wiki", id)) => ("wiki", id.to_owned()),
        _ => ("", args.id.clone()),
    };
    let id = checked_positional("id", &id)?;
    async fn get(
        cli: &str,
        program: Option<&Path>,
        env: &[(String, String)],
        cwd: &Path,
        project: &Path,
        id: &str,
    ) -> Result<String, String> {
        let Some(program) = program else {
            return Err(missing_cli(cli));
        };
        let args = vec![
            "get".to_owned(),
            "--json".to_owned(),
            "--project".to_owned(),
            project.to_string_lossy().into_owned(),
            "--".to_owned(),
            id.to_owned(),
        ];
        run_cli(program, &args, env, cwd, None, CLI_TIMEOUT)
            .await
            .map(|stdout| cap(&stdout, OUTPUT_CAP))
    }
    match store {
        "memory" => get(MEM_CLI, clis.mem.as_deref(), env, &cwd, &project, &id).await,
        "wiki" => get(WIKI_CLI, clis.wiki.as_deref(), env, &cwd, &project, &id).await,
        _ => {
            if clis.mem.is_none() && clis.wiki.is_none() {
                return Err(missing_cli(MEM_CLI));
            }
            if clis.mem.is_some() {
                match get(MEM_CLI, clis.mem.as_deref(), env, &cwd, &project, &id).await {
                    Ok(stdout) => return Ok(stdout),
                    Err(error) if not_found(&error) => {}
                    Err(error) => return Err(error),
                }
            }
            match get(WIKI_CLI, clis.wiki.as_deref(), env, &cwd, &project, &id).await {
                Ok(stdout) => Ok(stdout),
                Err(error) if clis.wiki.is_none() => {
                    Err(format!("`{MEM_CLI}` has no entry {id:?} and {error}"))
                }
                Err(error) => Err(error),
            }
        }
    }
}

pub(crate) async fn knowledge_save(
    clis: &Clis,
    env: &[(String, String)],
    args: &SaveArgs,
) -> Result<String, String> {
    let project = checked_path("knowledge_save", &args.path)?;
    let cwd = child_cwd(&project);
    let id = checked_positional("id", &args.id)?;
    let (cli, program) = match args.kind.as_str() {
        "memory" => (MEM_CLI, &clis.mem),
        "wiki" => (WIKI_CLI, &clis.wiki),
        other => {
            return Err(format!(
                "knowledge_save kind must be \"memory\" or \"wiki\", got {other:?}"
            ));
        }
    };
    let Some(program) = program.as_deref() else {
        return Err(missing_cli(cli));
    };
    let mut call = vec![
        "set".to_owned(),
        "--stdin".to_owned(),
        "--json".to_owned(),
        "--project".to_owned(),
        project.to_string_lossy().into_owned(),
    ];
    if let Some(description) = args.description.as_deref().filter(|d| !d.trim().is_empty()) {
        call.push("-d".to_owned());
        call.push(description.to_owned());
    }
    for glob in args.paths.as_deref().unwrap_or(&[]) {
        if glob.trim().is_empty() {
            continue;
        }
        call.push("-p".to_owned());
        call.push(glob.clone());
    }
    call.push("--".to_owned());
    call.push(id);
    run_cli(program, &call, env, &cwd, Some(&args.body), CLI_TIMEOUT)
        .await
        .map(|stdout| cap(&stdout, OUTPUT_CAP))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn default_path_fills_a_missing_or_blank_path_from_the_project_folder() {
        let filled = with_default_path(r#"{"query":"deploy"}"#, Some("/repo")).unwrap();
        let value: Value = serde_json::from_str(&filled).unwrap();
        assert_eq!(value, json!({"query": "deploy", "path": "/repo"}));

        let blank = with_default_path(r#"{"path":"  "}"#, Some("/repo")).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&blank).unwrap()["path"],
            "/repo"
        );
    }

    #[test]
    fn default_path_keeps_an_explicit_path_and_refuses_when_nothing_to_default_to() {
        let kept = with_default_path(r#"{"path":"/other"}"#, Some("/repo")).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&kept).unwrap()["path"],
            "/other"
        );

        let error = with_default_path("{}", None).unwrap_err();
        assert!(error.contains("no project folder"), "{error}");
        assert!(with_default_path("[]", Some("/repo")).is_err());
    }

    fn stub(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn recording_stub(dir: &Path, name: &str, log: &Path, output: &str) -> PathBuf {
        stub(
            dir,
            name,
            &format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" >> {}\ncat > /dev/null 2>&1 || true\nprintf '%s' '{}'\n",
                log.display(),
                output.replace('\'', "'\\''")
            ),
        )
    }

    fn test_env(dir: &Path) -> Vec<(String, String)> {
        let path = std::env::var("PATH").unwrap_or_default();
        vec![
            (
                "PATH".to_owned(),
                format!("{}:{}", dir.to_string_lossy(), path),
            ),
            ("HOME".to_owned(), dir.to_string_lossy().into_owned()),
        ]
    }

    fn project(dir: &Path) -> String {
        dir.join("proj").to_string_lossy().into_owned()
    }

    #[test]
    fn clis_resolve_on_the_given_path_and_report_missing() {
        let dir =
            std::env::temp_dir().join(format!("mango-knowledge-resolve-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        stub(&dir, MEM_CLI, "#!/bin/sh\n");
        let isolated = vec![("PATH".to_owned(), dir.to_string_lossy().into_owned())];
        let clis = resolve_clis(&isolated);
        assert_eq!(clis.mem, Some(dir.join(MEM_CLI)));
        assert_eq!(clis.wiki, None);
        let empty = resolve_clis(&[(
            "PATH".to_owned(),
            dir.join("nope").to_string_lossy().into_owned(),
        )]);
        assert!(empty.mem.is_none() && empty.wiki.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn for_returns_summaries_without_bodies_even_when_the_cli_output_is_huge() {
        let dir = std::env::temp_dir().join(format!("mango-knowledge-big-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        let body = "é".repeat(1024);
        let entries: Vec<Value> = (0..300)
            .map(|n| json!({ "id": format!("m{n}"), "description": "d", "body": body, "file": "/x", "paths": ["a/**"] }))
            .collect();
        let big = serde_json::to_string(&entries).unwrap();
        assert!(big.len() > OUTPUT_CAP);
        let log = dir.join("mem.args");
        recording_stub(&dir, MEM_CLI, &log, &big);
        let env = test_env(&dir);
        let clis = resolve_clis(&env);
        let out = knowledge_for(
            &clis,
            &env,
            &ForArgs {
                path: project(&dir),
            },
        )
        .await
        .unwrap();
        let parsed: Value = serde_json::from_str(&out).unwrap();
        let memory = parsed["memory"].as_array().unwrap();
        assert_eq!(memory.len(), 300);
        assert_eq!(memory[299]["id"], "m299");
        assert_eq!(memory[0]["paths"][0], "a/**");
        assert!(memory[0].get("body").is_none());
        assert!(memory[0].get("file").is_none());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn for_and_search_run_both_clis_with_json_flags_and_double_dash() {
        let dir = std::env::temp_dir().join(format!("mango-knowledge-run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        let mem_log = dir.join("mem.args");
        let wiki_log = dir.join("wiki.args");
        recording_stub(&dir, MEM_CLI, &mem_log, "[{\"id\":\"a\"}]");
        recording_stub(&dir, WIKI_CLI, &wiki_log, "[{\"id\":\"b\"}]");
        let env = test_env(&dir);
        let clis = resolve_clis(&env);
        let proj = project(&dir);

        let out = knowledge_for(
            &clis,
            &env,
            &ForArgs {
                path: format!("{proj}/src/lib.rs"),
            },
        )
        .await
        .unwrap();
        let parsed: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(parsed["memory"][0]["id"], "a");
        assert_eq!(parsed["wiki"][0]["id"], "b");
        let mem_args = std::fs::read_to_string(&mem_log).unwrap();
        let expected_for = format!("for\n--json\n--cwd\n{proj}\n--\n{proj}/src/lib.rs\n");
        assert_eq!(mem_args, expected_for, "{mem_args}");

        let out = knowledge_search(
            &clis,
            &env,
            &SearchArgs {
                query: "deploy".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap();
        let parsed: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(parsed["memory"][0]["id"], "a");
        let wiki_args = std::fs::read_to_string(&wiki_log).unwrap();
        let expected_search = format!("search\n--json\n--project\n{proj}\n--\ndeploy\n");
        assert!(wiki_args.ends_with(&expected_search), "{wiki_args}");

        // a query that looks like a flag is refused before it reaches the CLI
        let err = knowledge_search(
            &clis,
            &env,
            &SearchArgs {
                query: "--global".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("must not start with '-'"), "{err}");
        // a relative path is refused
        let err = knowledge_for(
            &clis,
            &env,
            &ForArgs {
                path: "src/lib.rs".to_owned(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("absolute"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn get_prefers_memory_then_wiki_and_honors_prefixes() {
        let dir = std::env::temp_dir().join(format!("mango-knowledge-get-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        let mem_log = dir.join("mem.args");
        let wiki_log = dir.join("wiki.args");
        stub(
            &dir,
            MEM_CLI,
            &format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" >> {}\nif [ \"$6\" = \"missing\" ]; then echo 'memory not found: missing' >&2; exit 1; fi\nprintf '%s' '{{\"id\":\"mem-one\"}}'\n",
                mem_log.display()
            ),
        );
        recording_stub(&dir, WIKI_CLI, &wiki_log, "{\"id\":\"wiki-one\"}");
        let env = test_env(&dir);
        let clis = resolve_clis(&env);
        let proj = project(&dir);

        let out = knowledge_get(
            &clis,
            &env,
            &GetArgs {
                id: "one".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(out, "{\"id\":\"mem-one\"}");

        let out = knowledge_get(
            &clis,
            &env,
            &GetArgs {
                id: "missing".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(out, "{\"id\":\"wiki-one\"}");

        let out = knowledge_get(
            &clis,
            &env,
            &GetArgs {
                id: "wiki:one".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(out, "{\"id\":\"wiki-one\"}");
        let wiki_args = std::fs::read_to_string(&wiki_log).unwrap();
        assert!(
            wiki_args.contains("get\n--json\n--project\n"),
            "{wiki_args}"
        );
        assert!(wiki_args.contains("--\none\n"), "{wiki_args}");
        let mem_args = std::fs::read_to_string(&mem_log).unwrap();
        assert!(!mem_args.contains("wiki:one"));

        let err = knowledge_get(
            &clis,
            &env,
            &GetArgs {
                id: "memory:missing".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("memory not found:"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn save_sends_set_stdin_json_and_paths_and_body_on_stdin() {
        let dir = std::env::temp_dir().join(format!("mango-knowledge-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        let log = dir.join("mem.args");
        let body_log = dir.join("mem.stdin");
        stub(
            &dir,
            MEM_CLI,
            &format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" >> {}\ncat >> {}\nprintf '%s' '{{\"saved\":true}}'\n",
                log.display(),
                body_log.display()
            ),
        );
        let env = test_env(&dir);
        let clis = resolve_clis(&env);
        let proj = project(&dir);

        let out = knowledge_save(
            &clis,
            &env,
            &SaveArgs {
                kind: "memory".to_owned(),
                id: "deploy/vps".to_owned(),
                description: Some("Deploy steps".to_owned()),
                paths: Some(vec!["crates/**".to_owned(), "  ".to_owned()]),
                body: "body text\n".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(out, "{\"saved\":true}");
        let args = std::fs::read_to_string(&log).unwrap();
        let expected = format!(
            "set\n--stdin\n--json\n--project\n{proj}\n-d\nDeploy steps\n-p\ncrates/**\n--\ndeploy/vps\n"
        );
        assert_eq!(args, expected, "{args}");
        assert_eq!(std::fs::read_to_string(&body_log).unwrap(), "body text\n");

        let err = knowledge_save(
            &clis,
            &env,
            &SaveArgs {
                kind: "wiki".to_owned(),
                id: "x".to_owned(),
                description: None,
                paths: None,
                body: "b".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains(WIKI_CLI), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_missing_cli_is_a_clear_error_and_a_failing_cli_reports_stderr() {
        let dir =
            std::env::temp_dir().join(format!("mango-knowledge-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        let empty = dir.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let empty_env = vec![("PATH".to_owned(), empty.to_string_lossy().into_owned())];
        let no_clis = resolve_clis(&empty_env);
        let proj = project(&dir);

        let err = knowledge_for(&no_clis, &empty_env, &ForArgs { path: proj.clone() })
            .await
            .unwrap_err();
        assert!(
            err.contains(MEM_CLI) && err.contains("not on the owner's login shell PATH"),
            "{err}"
        );
        let err = knowledge_search(
            &no_clis,
            &empty_env,
            &SearchArgs {
                query: "x".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("not on the owner's login shell PATH"), "{err}");
        let err = knowledge_get(
            &no_clis,
            &empty_env,
            &GetArgs {
                id: "x".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("not on the owner's login shell PATH"), "{err}");

        stub(
            &dir,
            MEM_CLI,
            "#!/bin/sh\necho 'boom: disk full' >&2\nexit 3\n",
        );
        let env = test_env(&dir);
        let clis = resolve_clis(&env);
        let out = knowledge_for(&clis, &env, &ForArgs { path: proj.clone() })
            .await
            .unwrap();
        let parsed: Value = serde_json::from_str(&out).unwrap();
        assert!(
            parsed["memory"]["error"]
                .as_str()
                .unwrap()
                .contains("boom: disk full"),
            "{out}"
        );
        assert!(
            parsed["wiki"]["error"].as_str().unwrap().contains(WIKI_CLI),
            "{out}"
        );

        let err = knowledge_get(
            &clis,
            &env,
            &GetArgs {
                id: "wiki:x".to_owned(),
                path: proj.clone(),
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains(WIKI_CLI), "{err}");
        let err = knowledge_save(
            &clis,
            &env,
            &SaveArgs {
                kind: "wiki".to_owned(),
                id: "x".to_owned(),
                description: None,
                paths: None,
                body: "b".to_owned(),
                path: proj,
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains(WIKI_CLI), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
