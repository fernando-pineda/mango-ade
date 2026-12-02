use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const SEGMENT_BYTES: u64 = 16 * 1024 * 1024;
const KEPT_SEGMENTS: usize = 4;
pub(crate) const MAX_RANGE: u32 = 1024 * 1024;

pub(crate) struct ScrollbackWriter {
    dir: PathBuf,
    file: File,
    segment_start: u64,
    total: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Range {
    pub start: u64,
    pub bytes: Vec<u8>,
    pub total: u64,
}

impl ScrollbackWriter {
    pub(crate) fn open(dir: &Path) -> io::Result<Self> {
        DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        let segment_start = segments(dir)?.last().copied().unwrap_or(0);
        let file = open_segment(dir, segment_start)?;
        let total = segment_start + file.metadata()?.len();
        Ok(Self {
            dir: dir.to_owned(),
            file,
            segment_start,
            total,
        })
    }

    pub(crate) fn total(&self) -> u64 {
        self.total
    }

    pub(crate) fn append(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.total - self.segment_start >= SEGMENT_BYTES {
            self.rotate()?;
        }
        self.file.write_all(bytes)?;
        self.total += bytes.len() as u64;
        Ok(())
    }

    fn rotate(&mut self) -> io::Result<()> {
        self.file = open_segment(&self.dir, self.total)?;
        self.segment_start = self.total;
        let starts = segments(&self.dir)?;
        let expired = starts.len().saturating_sub(KEPT_SEGMENTS);
        for start in &starts[..expired] {
            fs::remove_file(segment_path(&self.dir, *start))?;
        }
        Ok(())
    }
}

pub(crate) fn has_output(dir: &Path) -> bool {
    read_range(dir, 0, 0).is_ok_and(|range| range.total > 0)
}

pub(crate) fn read_range(dir: &Path, start: u64, len: u32) -> io::Result<Range> {
    let starts = segments(dir)?;
    let (Some(&first), Some(&last)) = (starts.first(), starts.last()) else {
        return Ok(Range {
            start: 0,
            bytes: Vec::new(),
            total: 0,
        });
    };
    let total = last + fs::metadata(segment_path(dir, last))?.len();
    let start = start.clamp(first, total);
    let end = total.min(start + u64::from(len.min(MAX_RANGE)));
    let mut bytes = Vec::new();
    for (index, &segment) in starts.iter().enumerate() {
        let segment_end = starts.get(index + 1).copied().unwrap_or(total);
        if segment_end <= start || segment >= end {
            continue;
        }
        let mut file = File::open(segment_path(dir, segment))?;
        let from = start.max(segment);
        file.seek(SeekFrom::Start(from - segment))?;
        file.take(end.min(segment_end) - from)
            .read_to_end(&mut bytes)?;
    }
    Ok(Range {
        start,
        bytes,
        total,
    })
}

fn segments(dir: &Path) -> io::Result<Vec<u64>> {
    let mut starts = Vec::new();
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        let start = name
            .to_str()
            .and_then(|name| name.parse().ok())
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("unexpected file {} in {}", name.display(), dir.display()),
                )
            })?;
        starts.push(start);
    }
    starts.sort_unstable();
    Ok(starts)
}

fn segment_path(dir: &Path, start: u64) -> PathBuf {
    dir.join(format!("{start:020}"))
}

fn open_segment(dir: &Path, start: u64) -> io::Result<File> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(segment_path(dir, start))
}
