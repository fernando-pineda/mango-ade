use std::os::unix::fs::MetadataExt;
use std::path::Path;

use crate::family::{Check, DisplayError, DoctorCheck, DoctorReport};
use crate::files;
use crate::systemd::Slice;
use crate::tools::{self, BUN, CHROME, FFMPEG, SYSTEMCTL, SYSTEMD_RUN, XVFB};
use crate::xvfb;

const MAX_USER_NAMESPACES: &str = "/proc/sys/user/max_user_namespaces";
const UNPRIVILEGED_USERNS_CLONE: &str = "/proc/sys/kernel/unprivileged_userns_clone";
const SETUID: u32 = 0o4000;

pub async fn report(instance: &str, probe_dir: &Path) -> DoctorReport {
    let xvfb = presence(XVFB);
    let user_namespaces = user_namespaces();
    let chrome = chrome(&user_namespaces);
    let slice = Slice::doctor(instance);
    let systemd_scope = systemd_scope(&slice).await;
    let xtest = if xvfb == Check::Ok && systemd_scope == Check::Ok {
        Check::from_result(xtest(&slice, probe_dir).await)
    } else {
        Check::Missing("needs Xvfb and a systemd user scope".to_owned())
    };
    let ffmpeg = presence(FFMPEG);
    let ready = [&xvfb, &chrome, &xtest, &systemd_scope, &ffmpeg]
        .iter()
        .all(|check| **check == Check::Ok);
    DoctorReport {
        ready,
        checks: vec![
            DoctorCheck::new("xvfb", xvfb, "sudo apt install xvfb"),
            DoctorCheck::new(
                "chrome",
                chrome,
                "install Google Chrome from https://www.google.com/chrome/, or make its chrome-sandbox setuid root",
            ),
            DoctorCheck::new("xtest", xtest, "sudo apt install xvfb"),
            DoctorCheck::new(
                "systemd-scope",
                systemd_scope,
                "loginctl enable-linger $USER, then log in again so the user systemd manager runs",
            ),
            DoctorCheck::new(
                "user-namespaces",
                user_namespaces,
                "sudo sysctl -w user.max_user_namespaces=15000 or sudo sysctl -w kernel.unprivileged_userns_clone=1, whichever the detail names",
            ),
            DoctorCheck::new("ffmpeg", ffmpeg, "sudo apt install ffmpeg"),
            DoctorCheck::new(
                "bun",
                presence(BUN),
                "install bun from https://bun.sh so bots drive their browser with Playwright",
            ),
        ],
    }
}

fn presence(tool: &str) -> Check {
    Check::from_result(tools::require(tool).map(|_| ()))
}

fn user_namespaces() -> Check {
    let limit = std::fs::read_to_string(MAX_USER_NAMESPACES)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok());
    if limit.unwrap_or(0) == 0 {
        return Check::Missing(format!("{MAX_USER_NAMESPACES} is 0 or unreadable"));
    }
    match std::fs::read_to_string(UNPRIVILEGED_USERNS_CLONE) {
        Ok(value) if value.trim() == "0" => {
            Check::Missing(format!("{UNPRIVILEGED_USERNS_CLONE} is 0"))
        }
        _ => Check::Ok,
    }
}

fn chrome(user_namespaces: &Check) -> Check {
    let program = match tools::require(CHROME) {
        Ok(program) => program,
        Err(error) => return Check::Missing(error.to_string()),
    };
    if *user_namespaces == Check::Ok {
        return Check::Ok;
    }
    let helper = std::fs::canonicalize(&program)
        .ok()
        .and_then(|real| real.parent().map(|dir| dir.join("chrome-sandbox")));
    let is_setuid_root = helper
        .as_deref()
        .and_then(|helper| helper.metadata().ok())
        .is_some_and(|meta| meta.uid() == 0 && meta.mode() & SETUID != 0);
    if is_setuid_root {
        Check::Ok
    } else {
        Check::Missing(
            "no Chrome sandbox: user namespaces are unavailable and chrome-sandbox is not setuid root"
                .to_owned(),
        )
    }
}

async fn systemd_scope(slice: &Slice) -> Check {
    let probe = async {
        for tool in [SYSTEMD_RUN, SYSTEMCTL] {
            tools::require(tool)?;
        }
        let program = tools::require("true")?;
        let output = slice.command(&program)?.output().await.map_err(|error| {
            DisplayError::Unavailable(format!("cannot run {SYSTEMD_RUN}: {error}"))
        })?;
        if output.status.success() {
            Ok(())
        } else {
            Err(DisplayError::Unavailable(format!(
                "{SYSTEMD_RUN} --user --scope failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            )))
        }
    };
    Check::from_result(probe.await)
}

async fn xtest(slice: &Slice, probe_dir: &Path) -> Result<(), DisplayError> {
    files::create_private_dir(probe_dir)?;
    let started = xvfb::start(slice, probe_dir).await;
    let has_xtest = started.map(|started| started.screen.has_xtest());
    slice.stop().await?;
    files::remove_dir(probe_dir)?;
    let has_xtest = has_xtest??;
    if has_xtest {
        Ok(())
    } else {
        Err(DisplayError::Unavailable(
            "Xvfb has no XTEST extension".to_owned(),
        ))
    }
}
