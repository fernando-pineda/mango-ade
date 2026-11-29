use std::path::Path;

use crate::family::DisplayError;
use crate::files::{self, failed};

const COOKIE_LENGTH: usize = 16;
const HEADER: &[u8] = b"\xff\xff\x00\x00\x00\x00\x00\x12MIT-MAGIC-COOKIE-1\x00\x10";

pub fn create(path: &Path) -> Result<Vec<u8>, DisplayError> {
    let cookie = files::random_bytes(COOKIE_LENGTH)?;
    files::write_private(path, &[HEADER, &cookie].concat())?;
    Ok(cookie)
}

pub fn read_cookie(path: &Path) -> Result<Vec<u8>, DisplayError> {
    let entry = std::fs::read(path).map_err(|error| failed(path, error))?;
    match entry.strip_prefix(HEADER) {
        Some(cookie) if cookie.len() == COOKIE_LENGTH => Ok(cookie.to_vec()),
        _ => Err(DisplayError::Failed(format!(
            "{}: not a mango Xauthority file",
            path.display()
        ))),
    }
}
