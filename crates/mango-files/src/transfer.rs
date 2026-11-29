use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use crate::entry::open_regular;
use crate::family::{FilesError, MAX_CHUNK, PREVIEW_LENGTH, Preview};
use crate::preview::detect;

pub(crate) fn read(path: &Path, offset: u64, length: u32) -> Result<Vec<u8>, FilesError> {
    let file = open_regular(path)?;
    Ok(read_at(file, offset, length.min(MAX_CHUNK))?)
}

pub(crate) fn preview(path: &Path) -> Result<Preview, FilesError> {
    let file = open_regular(path)?;
    let size = file.metadata()?.len();
    let bytes = read_at(file, 0, PREVIEW_LENGTH)?;
    Ok(Preview {
        kind: detect(&bytes),
        size,
        bytes,
    })
}

fn read_at(mut file: File, offset: u64, length: u32) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(u64::from(length)).read_to_end(&mut bytes)?;
    Ok(bytes)
}
