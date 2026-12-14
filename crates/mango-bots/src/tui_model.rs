use std::path::Path;
use std::time::Duration;

use mango_session::{
    OpencodeArg, is_opencode, opencode_args, opencode_directory, opencode_root_tui,
};
use serde_json::{Value, json};
use tokio::process::Command;

const SESSION_TIMEOUT: Duration = Duration::from_secs(15);
const MODEL_FLAGS: &[&str] = &["--model", "-m"];
const SPEC_FORMAT: &str = "provider/model[#variant]";

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Model {
    provider: String,
    id: String,
    variant: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ModelFlag {
    model: Model,
    at: usize,
    width: usize,
}

impl Model {
    fn parse(spec: &str) -> Result<Self, String> {
        let invalid = || format!("model {spec:?} must be {SPEC_FORMAT}");
        let (provider, rest) = spec.split_once('/').ok_or_else(invalid)?;
        let (id, variant) = match rest.rsplit_once('#') {
            Some((id, variant)) => (id, Some(variant)),
            None => (rest, None),
        };
        if provider.is_empty() || id.is_empty() || variant.is_some_and(str::is_empty) {
            return Err(invalid());
        }
        Ok(Self {
            provider: provider.to_owned(),
            id: id.to_owned(),
            variant: variant.map(str::to_owned),
        })
    }

    fn session_body(&self, directory: &str) -> Value {
        let mut model = json!({ "providerID": self.provider, "id": self.id });
        if let Some(variant) = &self.variant {
            model["variant"] = json!(variant);
        }
        json!({ "location": { "directory": directory }, "model": model })
    }
}

fn flags(args: &[String]) -> Vec<(usize, usize, &str, Option<&str>)> {
    opencode_args(args)
        .into_iter()
        .filter_map(|arg| match arg {
            OpencodeArg::Flag {
                at,
                width,
                name,
                value,
            } => Some((at, width, name, value)),
            OpencodeArg::Positional { .. } => None,
        })
        .collect()
}

pub(crate) fn find_model(program: &str, args: &[String]) -> Result<Option<ModelFlag>, String> {
    if !is_opencode(program) || !opencode_root_tui(args) {
        return Ok(None);
    }
    let flags = flags(args);
    let mut models = flags
        .iter()
        .filter(|(_, _, name, _)| MODEL_FLAGS.contains(name));
    let Some(&(at, width, _, value)) = models.next() else {
        return Ok(None);
    };
    if models.next().is_some() {
        return Err("--model can be passed only once".to_owned());
    }
    let spec = value
        .filter(|spec| !spec.is_empty())
        .ok_or_else(|| format!("--model needs a value: {SPEC_FORMAT}"))?;
    for (_, _, name, _) in &flags {
        match *name {
            "--session" | "-s" | "--continue" | "-c" => {
                return Err(format!(
                    "--model starts a new session, so it cannot be combined with {name}"
                ));
            }
            "--standalone" => {
                return Err(
                    "--model needs the background OpenCode server, so it cannot be combined with --standalone"
                        .to_owned(),
                );
            }
            _ => {}
        }
    }
    Ok(Some(ModelFlag {
        model: Model::parse(spec)?,
        at,
        width,
    }))
}

pub(crate) fn with_session(mut args: Vec<String>, flag: &ModelFlag, session: &str) -> Vec<String> {
    args.splice(
        flag.at..flag.at + flag.width,
        ["--session".to_owned(), session.to_owned()],
    );
    args
}

fn server(args: &[String]) -> Option<&str> {
    flags(args)
        .into_iter()
        .find_map(|(_, _, name, value)| (name == "--server").then_some(value).flatten())
        .filter(|url| !url.is_empty())
}

fn session_id(stdout: &str) -> Option<String> {
    let body: Value = serde_json::from_str(stdout.trim()).ok()?;
    body.pointer("/data/id")
        .or_else(|| body.get("id"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

pub(crate) async fn create_session(
    program: &Path,
    args: &[String],
    flag: &ModelFlag,
    cwd: &str,
    env: &[(String, String)],
) -> Result<String, String> {
    let directory = opencode_directory(args).map_or_else(
        || cwd.to_owned(),
        |dir| Path::new(cwd).join(dir).to_string_lossy().into_owned(),
    );
    let mut command = Command::new(program);
    command.args(["api", "session.create"]);
    if let Some(url) = server(args) {
        command.args(["--server", url]);
    }
    command
        .arg("-d")
        .arg(flag.model.session_body(&directory).to_string())
        .env_clear()
        .envs(env.iter().map(|(name, value)| (name, value)))
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(SESSION_TIMEOUT, command.output())
        .await
        .map_err(|_| {
            format!(
                "opencode api session.create did not answer within {} seconds",
                SESSION_TIMEOUT.as_secs()
            )
        })?
        .map_err(|error| format!("cannot run {} in {cwd}: {error}", program.display()))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if output.status.success()
        && let Some(id) = session_id(&stdout)
    {
        return Ok(id);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail: String = format!("{} {}", stderr.trim(), stdout.trim())
        .trim()
        .chars()
        .take(400)
        .collect();
    Err(format!(
        "opencode api session.create for model {}/{} failed ({}): {detail}",
        flag.model.provider, flag.model.id, output.status
    ))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn args(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_owned()).collect()
    }

    fn model(spec: &str) -> Model {
        Model::parse(spec).unwrap()
    }

    #[test]
    fn a_model_spec_is_provider_model_with_an_optional_variant() {
        assert_eq!(
            model("amazon-bedrock/global.openai.gpt-6.3-astra#medium"),
            Model {
                provider: "amazon-bedrock".to_owned(),
                id: "global.openai.gpt-6.3-astra".to_owned(),
                variant: Some("medium".to_owned()),
            }
        );
        assert_eq!(
            model("openrouter/anthropic/claude-x").id,
            "anthropic/claude-x"
        );
        assert_eq!(model("a/b").variant, None);
        for spec in ["", "model", "/b", "a/", "a/#high", "a/b#", "/#"] {
            let error = Model::parse(spec).unwrap_err();
            assert!(error.contains(SPEC_FORMAT), "{spec}: {error}");
        }
    }

    #[test]
    fn the_session_body_carries_the_directory_model_and_variant() {
        assert_eq!(
            model("p/m#high").session_body("/work"),
            json!({
                "location": { "directory": "/work" },
                "model": { "providerID": "p", "id": "m", "variant": "high" },
            })
        );
        assert_eq!(
            model("p/m").session_body("/work")["model"],
            json!({ "providerID": "p", "id": "m" })
        );
    }

    #[test]
    fn every_model_flag_form_is_replaced_in_place_by_the_session() {
        for (given, expected) in [
            (
                &["--model", "p/m#high", "--auto"][..],
                &["--session", "ses_1", "--auto"][..],
            ),
            (
                &["--auto", "--model=p/m", "."],
                &["--auto", "--session", "ses_1", "."],
            ),
            (
                &["-m", "p/m", "--prompt", "hi"],
                &["--session", "ses_1", "--prompt", "hi"],
            ),
            (&["-m=p/m#low"], &["--session", "ses_1"]),
        ] {
            let given = args(given);
            let flag = find_model("opencode", &given).unwrap().unwrap();
            assert_eq!(with_session(given, &flag, "ses_1"), args(expected));
        }
    }

    #[test]
    fn only_the_root_tui_of_opencode_is_translated() {
        for (program, given) in [
            ("opencode", &["run", "--model", "p/m"][..]),
            ("opencode", &["mini", "--model", "p/m"]),
            ("opencode", &["--server", "http://x", "acp", "-m", "p/m"]),
            ("other", &["--model", "p/m"]),
            ("opencode", &["--auto"]),
            ("opencode", &["--", "--model", "p/m"]),
        ] {
            assert_eq!(
                find_model(program, &args(given)),
                Ok(None),
                "{program} {given:?}"
            );
        }
        assert!(
            find_model(
                "/home/me/.opencode/bin/opencode",
                &args(&["--model", "p/m"])
            )
            .unwrap()
            .is_some()
        );
    }

    #[test]
    fn a_model_flag_that_cannot_work_is_refused_with_the_reason() {
        for (given, expected) in [
            (&["--model"][..], "--model needs a value"),
            (&["--model="], "--model needs a value"),
            (&["-m", "p/m", "--model", "p/n"], "only once"),
            (&["--model", "p/m", "--session", "ses_1"], "--session"),
            (&["--model", "p/m", "-s=ses_1"], "-s"),
            (&["-c", "--model", "p/m"], "-c"),
            (&["--model", "p/m", "--continue"], "--continue"),
            (&["--model", "p/m", "--standalone"], "--standalone"),
            (&["--model", "p/m#"], SPEC_FORMAT),
            (&["--model", "p"], SPEC_FORMAT),
        ] {
            let error = find_model("opencode", &args(given)).unwrap_err();
            assert!(error.contains(expected), "{given:?}: {error}");
        }
    }

    #[test]
    fn flag_values_are_not_mistaken_for_conflicting_flags() {
        let given = args(&["--model", "p/m", "--prompt", "-c", "--log-level=-s"]);
        assert!(find_model("opencode", &given).unwrap().is_some());
    }

    #[test]
    fn the_server_flag_is_forwarded_in_both_forms() {
        assert_eq!(
            server(&args(&["--server", "http://x:1", "-m", "p/m"])),
            Some("http://x:1")
        );
        assert_eq!(
            server(&args(&["--server=http://y", "-m", "p/m"])),
            Some("http://y")
        );
        assert_eq!(server(&args(&["-m", "p/m"])), None);
        assert_eq!(server(&args(&["--server="])), None);
    }

    #[test]
    fn the_session_id_is_read_from_data_or_the_top_level() {
        assert_eq!(
            session_id(r#"{"data":{"id":"ses_1"}}"#),
            Some("ses_1".to_owned())
        );
        assert_eq!(session_id("{\"id\":\"ses_2\"}\n"), Some("ses_2".to_owned()));
        assert_eq!(session_id(r#"{"data":{}}"#), None);
        assert_eq!(session_id("not json"), None);
    }

    fn fake_opencode(dir: &Path, script: &str) -> std::path::PathBuf {
        let path = dir.join("opencode");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("mango-opencode-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn the_session_is_created_with_the_model_server_cwd_and_env() {
        let dir = scratch("create");
        let log = dir.join("log");
        let program = fake_opencode(
            &dir,
            &format!(
                "printf '%s\\n' \"$PWD|$AWS_PROFILE|$*\" > {log}\nprintf '{{\"data\":{{\"id\":\"ses_fake\"}}}}'",
                log = log.display()
            ),
        );
        let given = args(&["--server", "http://x:1", "--model", "p/m#high"]);
        let flag = find_model("opencode", &given).unwrap().unwrap();
        let env = vec![("AWS_PROFILE".to_owned(), "work".to_owned())];
        let id = create_session(&program, &given, &flag, dir.to_str().unwrap(), &env)
            .await
            .unwrap();
        let logged = std::fs::read_to_string(&log).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(id, "ses_fake");
        let body = json!({
            "location": { "directory": dir.to_str().unwrap() },
            "model": { "providerID": "p", "id": "m", "variant": "high" },
        });
        assert_eq!(
            logged.trim(),
            format!(
                "{}|work|api session.create --server http://x:1 -d {body}",
                dir.display()
            )
        );
    }

    #[tokio::test]
    async fn a_directory_argument_is_where_the_session_is_created() {
        let dir = scratch("directory");
        let log = dir.join("log");
        let program = fake_opencode(
            &dir,
            &format!(
                "printf '%s\\n' \"$*\" > {log}\nprintf '{{\"id\":\"ses_dir\"}}'",
                log = log.display()
            ),
        );
        let cwd = dir.to_str().unwrap();
        let mut logged = Vec::new();
        for directory in ["sub", "/elsewhere"] {
            let given = args(&["-m", "p/m", directory]);
            let flag = find_model("opencode", &given).unwrap().unwrap();
            let id = create_session(&program, &given, &flag, cwd, &[])
                .await
                .unwrap();
            assert_eq!(id, "ses_dir");
            logged.push(std::fs::read_to_string(&log).unwrap());
        }
        std::fs::remove_dir_all(&dir).unwrap();
        for (line, directory) in logged
            .iter()
            .zip([format!("{cwd}/sub"), "/elsewhere".to_owned()])
        {
            let body = json!({
                "location": { "directory": directory },
                "model": { "providerID": "p", "id": "m" },
            });
            assert_eq!(line.trim(), format!("api session.create -d {body}"));
        }
    }

    #[tokio::test]
    async fn a_failed_session_create_reports_the_exit_status_and_output() {
        let dir = scratch("failed");
        let program = fake_opencode(&dir, "echo 'no such model' >&2\nexit 3");
        let flag = find_model("opencode", &args(&["-m", "p/m"]))
            .unwrap()
            .unwrap();
        let error = create_session(&program, &[], &flag, dir.to_str().unwrap(), &[])
            .await
            .unwrap_err();
        let silent = fake_opencode(&dir, "printf '{\"data\":{}}'");
        let missing = create_session(&silent, &[], &flag, dir.to_str().unwrap(), &[])
            .await
            .unwrap_err();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(
            error.contains("p/m")
                && error.contains("exit status: 3")
                && error.contains("no such model"),
            "{error}"
        );
        assert!(missing.contains("{\"data\":{}}"), "{missing}");
    }
}
