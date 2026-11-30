use std::process::Command;

use tauri::Url;

use crate::place::CommandError;

const OPENER: &str = if cfg!(target_os = "macos") {
    "open"
} else {
    "xdg-open"
};

pub fn open_url(url: &str) -> Result<(), CommandError> {
    let url = Url::parse(url).map_err(|_| CommandError::BadInput("not a URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(CommandError::BadInput("only http and https links open"));
    }
    let mut child = Command::new(OPENER)
        .arg(url.as_str())
        .spawn()
        .map_err(|error| CommandError::Refused(format!("cannot run {OPENER}: {error}")))?;
    std::thread::spawn(move || match child.wait() {
        Ok(status) if status.success() => {}
        Ok(status) => eprintln!("{OPENER} exited with {status}"),
        Err(error) => eprintln!("{OPENER} was not reaped: {error}"),
    });
    Ok(())
}
