use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use crate::family::{DesignError, RepoChange, RepoFile, RepoStatus};

const GIT_TIMEOUT: Duration = Duration::from_secs(30);
const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_LISTED_FILES: usize = 5000;
const MAX_UNTRACKED_COUNTED: usize = 500;
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
pub const MAX_WRITE_FILES: usize = 200;
const MAX_WRITE_BYTES: usize = 8 * 1024 * 1024;
const MAX_MESSAGE: usize = 5000;
const MAX_TITLE: usize = 256;
const MAX_BODY: usize = 65_536;
const SOURCE_EXTENSIONS: [&str; 2] = ["tsx", "jsx"];
const WRITE_EXTENSIONS: [&str; 4] = ["tsx", "jsx", "ts", "css"];

fn invalid(message: impl Into<String>) -> DesignError {
    DesignError::Invalid(message.into())
}

async fn run(
    program: &Path,
    cwd: &Path,
    args: &[&str],
    limit: Duration,
) -> Result<String, DesignError> {
    let name = program.file_name().map_or_else(
        || program.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    let child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => {
                invalid(format!("{name} is not installed on this machine"))
            }
            _ => invalid(format!("could not run {name}: {error}")),
        })?;
    let output = tokio::time::timeout(limit, child.wait_with_output())
        .await
        .map_err(|_| {
            invalid(format!(
                "{name} {} took longer than {} s",
                args.first().unwrap_or(&""),
                limit.as_secs()
            ))
        })?
        .map_err(|error| invalid(format!("{name} failed: {error}")))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    let tail: Vec<&str> = detail.lines().rev().take(6).collect();
    let detail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
    Err(invalid(format!(
        "{name} {}: {detail}",
        args.first().unwrap_or(&"")
    )))
}

pub fn relative(path: &str, what: &str) -> Result<PathBuf, DesignError> {
    let trimmed = path.trim().trim_matches('/');
    if trimmed.len() > 1024 || trimmed.contains('\0') || trimmed.contains('\\') {
        return Err(invalid(format!("{what} is not a valid relative path")));
    }
    let candidate = Path::new(trimmed);
    let mut clean = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part)
                if !part.to_string_lossy().starts_with('-')
                    && !part.eq_ignore_ascii_case(".git") =>
            {
                clean.push(part)
            }
            Component::CurDir => {}
            _ => return Err(invalid(format!("{what} must stay inside the repository"))),
        }
    }
    Ok(clean)
}

fn extension_in(path: &Path, allowed: &[&str]) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| allowed.contains(&extension))
}

fn lines(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

fn nul_split(text: &str) -> impl Iterator<Item = &str> {
    text.split('\0').filter(|part| !part.is_empty())
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

pub fn branch_name(name: &str) -> Result<&str, DesignError> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > 200
        || name.starts_with(['-', '+'])
        || name.chars().any(|c| c.is_control() || c == ' ')
    {
        return Err(invalid(format!("{name:?} is not a valid branch name")));
    }
    Ok(name)
}

pub struct Repo {
    root: PathBuf,
    dir: PathBuf,
    git: PathBuf,
    gh: PathBuf,
}

impl Repo {
    pub async fn link(path: &str, dir: &str, git: &Path, gh: &Path) -> Result<Self, DesignError> {
        let path = Path::new(path.trim());
        if !path.is_absolute() {
            return Err(invalid("the repository path must be absolute"));
        }
        let canonical = tokio::fs::canonicalize(path)
            .await
            .map_err(|error| invalid(format!("{}: {error}", path.display())))?;
        if !canonical.is_dir() {
            return Err(invalid(format!("{} is not a folder", canonical.display())));
        }
        let top = run(
            git,
            &canonical,
            &["rev-parse", "--show-toplevel"],
            GIT_TIMEOUT,
        )
        .await
        .map_err(|_| {
            invalid(format!(
                "{} is not inside a Git repository",
                canonical.display()
            ))
        })?;
        let root = tokio::fs::canonicalize(top.trim())
            .await
            .map_err(|error| invalid(format!("{}: {error}", top.trim())))?;
        let repo = Self {
            root,
            dir: relative(dir, "the code folder")?,
            git: git.to_owned(),
            gh: gh.to_owned(),
        };
        Ok(repo)
    }

    pub fn open(root: &str, dir: &str, git: &Path, gh: &Path) -> Result<Self, DesignError> {
        Ok(Self {
            root: PathBuf::from(root),
            dir: relative(dir, "the code folder")?,
            git: git.to_owned(),
            gh: gh.to_owned(),
        })
    }

    pub fn root(&self) -> String {
        self.root.display().to_string()
    }

    pub fn dir(&self) -> String {
        self.dir.display().to_string()
    }

    async fn git(&self, args: &[&str]) -> Result<String, DesignError> {
        run(&self.git, &self.root, args, GIT_TIMEOUT).await
    }

    async fn succeeds(&self, args: &[&str]) -> bool {
        self.git(args).await.is_ok()
    }

    async fn base(&self) -> Result<String, DesignError> {
        if self
            .succeeds(&["rev-parse", "--verify", "--quiet", "HEAD"])
            .await
        {
            return Ok("HEAD".to_owned());
        }
        Ok(self
            .git(&["hash-object", "-t", "tree", "/dev/null"])
            .await?
            .trim()
            .to_owned())
    }

    async fn changes(&self) -> Result<Vec<RepoChange>, DesignError> {
        let base = self.base().await?;
        let mut changes: BTreeMap<String, RepoChange> = BTreeMap::new();
        let statuses = self
            .git(&["diff", "--name-status", "-z", "--no-renames", &base, "--"])
            .await?;
        let mut parts = nul_split(&statuses);
        while let (Some(status), Some(path)) = (parts.next(), parts.next()) {
            let status = match status.chars().next() {
                Some('A') => "added",
                Some('D') => "deleted",
                _ => "modified",
            };
            changes.insert(
                path.to_owned(),
                RepoChange {
                    path: path.to_owned(),
                    status: status.to_owned(),
                    added: 0,
                    deleted: 0,
                },
            );
        }
        let numstat = self
            .git(&["diff", "--numstat", "-z", "--no-renames", &base, "--"])
            .await?;
        for record in nul_split(&numstat) {
            let mut fields = record.splitn(3, '\t');
            let (Some(added), Some(deleted), Some(path)) =
                (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            let entry = changes
                .entry(path.to_owned())
                .or_insert_with(|| RepoChange {
                    path: path.to_owned(),
                    status: "modified".to_owned(),
                    added: 0,
                    deleted: 0,
                });
            entry.added = added.parse().unwrap_or(0);
            entry.deleted = deleted.parse().unwrap_or(0);
        }
        let untracked = self
            .git(&["ls-files", "-z", "--others", "--exclude-standard"])
            .await?;
        for (at, path) in nul_split(&untracked).enumerate() {
            let added = if at < MAX_UNTRACKED_COUNTED {
                self.line_count(path).await
            } else {
                0
            };
            changes.insert(
                path.to_owned(),
                RepoChange {
                    path: path.to_owned(),
                    status: "untracked".to_owned(),
                    added,
                    deleted: 0,
                },
            );
        }
        Ok(changes.into_values().collect())
    }

    async fn line_count(&self, path: &str) -> u32 {
        let full = self.root.join(path);
        match tokio::fs::symlink_metadata(&full).await {
            Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_FILE_BYTES as u64 => {}
            _ => return 0,
        }
        match tokio::fs::read(&full).await {
            Ok(bytes) if !bytes.contains(&0) => {
                let newlines = bytes.iter().filter(|byte| **byte == b'\n').count();
                count(newlines + usize::from(bytes.last().is_some_and(|last| *last != b'\n')))
            }
            _ => 0,
        }
    }

    pub async fn status(&self) -> Result<RepoStatus, DesignError> {
        let branch = self
            .git(&["symbolic-ref", "--quiet", "--short", "HEAD"])
            .await
            .map(|out| out.trim().to_owned())
            .unwrap_or_default();
        let branches = lines(
            &self
                .git(&["for-each-ref", "--format=%(refname:short)", "refs/heads"])
                .await?,
        );
        let remote_branches = lines(
            &self
                .git(&["for-each-ref", "--format=%(refname:short)", "refs/remotes"])
                .await?,
        )
        .into_iter()
        .filter(|name| !name.ends_with("/HEAD") && name.contains('/'))
        .collect();
        let remote = self
            .git(&["remote", "get-url", "origin"])
            .await
            .ok()
            .map(|url| url.trim().to_owned())
            .filter(|url| !url.is_empty());
        let upstream = self
            .succeeds(&[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{upstream}",
            ])
            .await;
        let ahead = if self
            .succeeds(&["rev-parse", "--verify", "--quiet", "HEAD"])
            .await
        {
            self.git(&["rev-list", "--count", "HEAD", "--not", "--remotes"])
                .await?
                .trim()
                .parse()
                .unwrap_or(0)
        } else {
            0
        };
        let changes = self.changes().await?;
        Ok(RepoStatus {
            path: self.root(),
            dir: self.dir(),
            branch,
            branches,
            remote_branches,
            remote,
            upstream,
            ahead,
            added: changes
                .iter()
                .map(|change| change.added)
                .fold(0, u32::saturating_add),
            deleted: changes
                .iter()
                .map(|change| change.deleted)
                .fold(0, u32::saturating_add),
            changes,
        })
    }

    pub async fn files(&self) -> Result<Vec<String>, DesignError> {
        let listed = self
            .git(&[
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
                "--",
                "*.tsx",
                "*.jsx",
            ])
            .await?;
        let mut files: Vec<String> = nul_split(&listed)
            .take(MAX_LISTED_FILES)
            .map(str::to_owned)
            .collect();
        files.sort();
        files.dedup();
        Ok(files)
    }

    async fn inside(&self, relative_path: &Path) -> Result<PathBuf, DesignError> {
        let full = self.root.join(relative_path);
        let mut existing = full.as_path();
        while !existing.exists() {
            existing = existing
                .parent()
                .ok_or_else(|| invalid("the path must stay inside the repository"))?;
        }
        let canonical = tokio::fs::canonicalize(existing)
            .await
            .map_err(|error| invalid(error.to_string()))?;
        if !canonical.starts_with(&self.root) {
            return Err(invalid("the path must stay inside the repository"));
        }
        if let Ok(metadata) = tokio::fs::symlink_metadata(&full).await
            && metadata.file_type().is_symlink()
        {
            return Err(invalid(format!(
                "{} is a symbolic link",
                relative_path.display()
            )));
        }
        Ok(full)
    }

    pub async fn read(&self, path: &str) -> Result<RepoFile, DesignError> {
        let clean = relative(path, "the file")?;
        if !extension_in(&clean, &SOURCE_EXTENSIONS) {
            return Err(invalid("only .tsx and .jsx files can be imported"));
        }
        let full = self.inside(&clean).await?;
        let metadata = tokio::fs::metadata(&full)
            .await
            .map_err(|error| invalid(format!("{}: {error}", clean.display())))?;
        if metadata.len() > MAX_FILE_BYTES as u64 {
            return Err(DesignError::Limit(format!(
                "{} is larger than 1 MiB",
                clean.display()
            )));
        }
        let bytes = tokio::fs::read(&full)
            .await
            .map_err(|error| invalid(format!("{}: {error}", clean.display())))?;
        let text = String::from_utf8(bytes)
            .map_err(|_| invalid(format!("{} is not UTF-8 text", clean.display())))?;
        Ok(RepoFile {
            path: clean.display().to_string(),
            text,
        })
    }

    pub async fn write(&self, files: Vec<RepoFile>) -> Result<(), DesignError> {
        if files.len() > MAX_WRITE_FILES {
            return Err(DesignError::Limit(format!(
                "at most {MAX_WRITE_FILES} files per sync"
            )));
        }
        if files.iter().map(|file| file.text.len()).sum::<usize>() > MAX_WRITE_BYTES {
            return Err(DesignError::Limit("a sync writes at most 8 MiB".to_owned()));
        }
        let mut planned = Vec::with_capacity(files.len());
        for file in files {
            let clean = relative(&file.path, "the file")?;
            if !clean.starts_with(&self.dir) || clean == self.dir {
                return Err(invalid(format!(
                    "{} is outside the code folder {}",
                    clean.display(),
                    self.dir.display()
                )));
            }
            if !extension_in(&clean, &WRITE_EXTENSIONS) {
                return Err(invalid(format!(
                    "{} must be a .tsx, .jsx, .ts or .css file",
                    clean.display()
                )));
            }
            if file.text.len() > MAX_FILE_BYTES {
                return Err(DesignError::Limit(format!(
                    "{} is larger than 1 MiB",
                    clean.display()
                )));
            }
            planned.push((self.inside(&clean).await?, file.text));
        }
        for (full, text) in planned {
            if let Some(parent) = full.parent() {
                tokio::fs::create_dir_all(parent)
                    .await
                    .map_err(|error| invalid(format!("{}: {error}", parent.display())))?;
                let canonical = tokio::fs::canonicalize(parent)
                    .await
                    .map_err(|error| invalid(error.to_string()))?;
                if !canonical.starts_with(&self.root) {
                    return Err(invalid("the path must stay inside the repository"));
                }
            }
            tokio::fs::write(&full, text)
                .await
                .map_err(|error| invalid(format!("{}: {error}", full.display())))?;
        }
        Ok(())
    }

    pub async fn switch(&self, branch: &str, create: bool) -> Result<(), DesignError> {
        let branch = branch_name(branch)?;
        self.git(&["check-ref-format", "--branch", branch])
            .await
            .map_err(|_| invalid(format!("{branch:?} is not a valid branch name")))?;
        if create {
            self.git(&["switch", "-c", branch]).await?;
            return Ok(());
        }
        let dirty = self.changes().await?.len();
        if dirty > 0 {
            return Err(invalid(format!(
                "this repository has {dirty} uncommitted changed files; commit them before switching branch"
            )));
        }
        let local = lines(
            &self
                .git(&["for-each-ref", "--format=%(refname:short)", "refs/heads"])
                .await?,
        );
        if local.iter().any(|name| name == branch) {
            self.git(&["switch", branch]).await?;
        } else if self
            .succeeds(&[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/remotes/{branch}"),
            ])
            .await
        {
            self.git(&["switch", "--track", branch]).await?;
        } else {
            self.git(&["switch", branch]).await?;
        }
        Ok(())
    }

    pub async fn commit(&self, message: &str) -> Result<(), DesignError> {
        let message = message.trim();
        if message.is_empty() || message.chars().count() > MAX_MESSAGE || message.contains('\0') {
            return Err(invalid("the commit message must have 1 to 5000 characters"));
        }
        let scope = if self.dir.as_os_str().is_empty() {
            "."
        } else {
            self.dir
                .to_str()
                .ok_or_else(|| invalid("the code folder is not valid UTF-8"))?
        };
        self.git(&["add", "--all", "--", scope]).await?;
        if self
            .succeeds(&["diff", "--cached", "--quiet", "--", scope])
            .await
        {
            return Err(invalid(format!("there is nothing to commit in {scope}")));
        }
        run(
            &self.git,
            &self.root,
            &["commit", "--quiet", "--message", message, "--", scope],
            NETWORK_TIMEOUT,
        )
        .await?;
        Ok(())
    }

    async fn current_branch(&self) -> Result<String, DesignError> {
        let branch = self
            .git(&["symbolic-ref", "--quiet", "--short", "HEAD"])
            .await
            .map_err(|_| invalid("check out a branch first; HEAD is detached"))?;
        Ok(branch.trim().to_owned())
    }

    pub async fn push(&self) -> Result<(), DesignError> {
        let branch = self.current_branch().await?;
        if !self.succeeds(&["remote", "get-url", "origin"]).await {
            return Err(invalid("this repository has no origin remote"));
        }
        run(
            &self.git,
            &self.root,
            &[
                "push",
                "--set-upstream",
                "origin",
                &format!("refs/heads/{branch}:refs/heads/{branch}"),
            ],
            NETWORK_TIMEOUT,
        )
        .await?;
        Ok(())
    }

    pub async fn pull_request(
        &self,
        title: &str,
        body: &str,
        base: &str,
    ) -> Result<String, DesignError> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > MAX_TITLE {
            return Err(invalid(
                "the pull request title must have 1 to 256 characters",
            ));
        }
        if body.len() > MAX_BODY {
            return Err(DesignError::Limit(
                "the pull request body is larger than 64 KiB".to_owned(),
            ));
        }
        let base = branch_name(base)?;
        let head = self.current_branch().await?;
        if head == base {
            return Err(invalid(format!(
                "switch to a branch other than {base} to open a pull request"
            )));
        }
        let output = run(
            &self.gh,
            &self.root,
            &[
                "pr", "create", "--title", title, "--body", body, "--base", base, "--head", &head,
            ],
            NETWORK_TIMEOUT,
        )
        .await
        .map_err(|error| match error {
            DesignError::Invalid(message)
                if message.contains("auth login") || message.contains("not logged") =>
            {
                invalid("GitHub CLI is not signed in on this machine; run gh auth login there")
            }
            other => other,
        })?;
        output
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| line.starts_with("https://"))
            .map(str::to_owned)
            .ok_or_else(|| {
                invalid(format!(
                    "gh did not return a pull request URL: {}",
                    output.trim()
                ))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_cannot_escape_the_repository() {
        assert_eq!(
            relative("src/design/", "x").unwrap(),
            PathBuf::from("src/design")
        );
        assert_eq!(
            relative("./a/./b.tsx", "x").unwrap(),
            PathBuf::from("a/b.tsx")
        );
        assert_eq!(
            relative("/src/app.tsx", "x").unwrap(),
            PathBuf::from("src/app.tsx")
        );
        for bad in [
            "../x",
            "a/../../b",
            "a/-rf",
            "a\\b",
            "a\0b",
            ".git/hooks/x.ts",
            "a/.GIT/x.ts",
        ] {
            assert!(relative(bad, "x").is_err(), "{bad}");
        }
    }

    #[test]
    fn branch_names_refuse_options_and_spaces() {
        assert_eq!(branch_name(" feat/x ").unwrap(), "feat/x");
        for bad in ["", "-f", "--force", "+main", "a b", "a\nb"] {
            assert!(branch_name(bad).is_err(), "{bad:?}");
        }
    }
}
