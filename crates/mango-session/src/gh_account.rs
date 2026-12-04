use std::process::{Command, Stdio};

pub(crate) const GH_USER_VARIABLE: &str = "MANGO_GH_USER";
pub(crate) const GH_TOKEN_VARIABLE: &str = "GH_TOKEN";
const MAX_LOGIN_LEN: usize = 39;

pub(crate) fn valid_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= MAX_LOGIN_LEN
        && !login.starts_with('-')
        && !login.ends_with('-')
        && login
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
}

pub(crate) fn token(login: &str, env: &[(String, String)]) -> Result<String, String> {
    if !valid_login(login) {
        return Err(format!("{login:?} is not a valid GitHub login"));
    }
    let output = Command::new("gh")
        .args(["auth", "token", &format!("--user={login}")])
        .env_clear()
        .envs(env.iter().map(|(key, value)| (key, value)))
        .env_remove(GH_TOKEN_VARIABLE)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("cannot run gh: {error}"))?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if output.status.success() && !token.is_empty() {
        return Ok(token);
    }
    let reason = String::from_utf8_lossy(&output.stderr);
    Err(reason
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("gh returned no token")
        .trim()
        .to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logins_that_could_pass_as_flags_are_refused() {
        for login in ["octo", "octo-cat", "a1"] {
            assert!(valid_login(login), "{login}");
        }
        for login in [
            "",
            "-h",
            "--hostname",
            "octo-",
            "a b",
            "a;b",
            &"a".repeat(40),
        ] {
            assert!(!valid_login(login), "{login}");
        }
        assert!(
            token("-h", &[])
                .unwrap_err()
                .contains("not a valid GitHub login")
        );
    }
}
