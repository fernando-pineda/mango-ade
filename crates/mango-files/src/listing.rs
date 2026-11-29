use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::Path;

use crate::entry::stat_entry;
use crate::family::{Entry, Listing, MAX_PAGE};

pub(crate) fn list(path: &Path, after: Option<&OsStr>, limit: u32) -> io::Result<Listing> {
    let mut names = fs::read_dir(path)?
        .map(|entry| entry.map(|entry| entry.file_name()))
        .collect::<io::Result<Vec<_>>>()?;
    names.sort_unstable();
    let start = after.map_or(0, |after| {
        names.partition_point(|name| name.as_os_str() <= after)
    });
    let end = names.len().min(start + limit.clamp(1, MAX_PAGE) as usize);
    let entries = names[start..end]
        .iter()
        .filter_map(|name| listable(&path.join(name), name))
        .collect::<io::Result<Vec<_>>>()?;
    Ok(Listing {
        entries,
        next_after: (end < names.len()).then(|| names[end - 1].clone()),
    })
}

fn listable(path: &Path, name: &OsString) -> Option<io::Result<Entry>> {
    match stat_entry(path, name.clone()) {
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => Some(Err(error)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => {
            eprintln!("listing skips {}: {error}", path.display());
            None
        }
        entry => Some(entry),
    }
}
