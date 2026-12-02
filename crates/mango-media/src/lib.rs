mod image;
mod tools;
mod video;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use crate::image::{compress_image_bytes, compress_image_file};
pub use crate::video::{
    compress_video_bytes, compress_video_file, extract_video_review, probe_video,
};

pub const DEFAULT_MAX_VIDEO_BYTES: usize = 12 * 1024 * 1024;
pub const DEFAULT_MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_TARGET_VIDEO_BYTES: usize = 11_500_000;
pub const DEFAULT_TARGET_IMAGE_BYTES: usize = 7_800_000;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error(
        "media still exceeds limit after compression ({original_bytes} -> {compressed_bytes} bytes, max {max_bytes} bytes)"
    )]
    StillTooLarge {
        original_bytes: usize,
        compressed_bytes: usize,
        max_bytes: usize,
    },
    #[error("required media tool '{tool}' was not found on PATH")]
    ToolNotFound { tool: &'static str },
    #[error("media tool '{tool}' failed: {detail}")]
    CommandFailed { tool: &'static str, detail: String },
    #[error("invalid media: {0}")]
    InvalidMedia(String),
    #[error("unsupported media type: {0}")]
    UnsupportedMedia(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoMetadata {
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
    pub fps: f64,
    pub has_audio: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadata {
    pub width: u32,
    pub height: u32,
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaMetadata {
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<ImageMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoReview {
    pub metadata: VideoMetadata,
    pub keyframes: Vec<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcript: Option<String>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompressedMedia {
    pub name: Option<String>,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub compressed: bool,
    pub metadata: Option<MediaMetadata>,
}

pub fn compress_attachment(
    name: Option<&str>,
    mime_type: &str,
    bytes: Vec<u8>,
    max_bytes: Option<usize>,
) -> Result<CompressedMedia, MediaError> {
    let normalized = mime_type.trim().to_ascii_lowercase();
    if normalized.starts_with("video/") {
        let limit = max_bytes.unwrap_or(DEFAULT_MAX_VIDEO_BYTES);
        compress_video_bytes(name, mime_type, bytes, limit)
    } else if normalized.starts_with("image/") {
        let limit = max_bytes.unwrap_or(DEFAULT_MAX_IMAGE_BYTES);
        compress_image_bytes(name, mime_type, bytes, limit)
    } else {
        let original_bytes = bytes.len();
        if let Some(limit) = max_bytes
            && original_bytes > limit
        {
            return Err(MediaError::UnsupportedMedia(mime_type.to_owned()));
        }
        Ok(CompressedMedia {
            name: name.map(ToOwned::to_owned),
            mime_type: mime_type.to_owned(),
            bytes,
            original_bytes,
            compressed_bytes: original_bytes,
            compressed: false,
            metadata: None,
        })
    }
}

pub fn format_video_summary(
    metadata: &VideoMetadata,
    original_bytes: usize,
    final_bytes: usize,
) -> String {
    if original_bytes != final_bytes {
        format!(
            "Video: {}x{}, {:.1}s, compressed {} -> {}",
            metadata.width,
            metadata.height,
            metadata.duration_secs,
            format_bytes(original_bytes),
            format_bytes(final_bytes),
        )
    } else {
        format!(
            "Video: {}x{}, {:.1}s, {}",
            metadata.width,
            metadata.height,
            metadata.duration_secs,
            format_bytes(final_bytes),
        )
    }
}

pub fn format_image_summary(
    width: u32,
    height: u32,
    original_bytes: usize,
    final_bytes: usize,
) -> String {
    if original_bytes != final_bytes {
        format!(
            "Image: {width}x{height}, compressed {} -> {}",
            format_bytes(original_bytes),
            format_bytes(final_bytes),
        )
    } else {
        format!("Image: {width}x{height}, {}", format_bytes(final_bytes))
    }
}

pub fn format_bytes(bytes: usize) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let value = bytes as f64;
    if value >= MB {
        format!("{:.1} MB", value / MB)
    } else if value >= KB {
        format!("{:.1} KB", value / KB)
    } else {
        format!("{bytes} B")
    }
}

pub(crate) fn video_target_bytes(max_bytes: usize) -> usize {
    if max_bytes == DEFAULT_MAX_VIDEO_BYTES {
        return DEFAULT_TARGET_VIDEO_BYTES;
    }
    let proportional = max_bytes.saturating_mul(92) / 100;
    proportional.max(1).min(max_bytes)
}

pub(crate) fn image_target_bytes(max_bytes: usize) -> usize {
    if max_bytes == DEFAULT_MAX_IMAGE_BYTES {
        return DEFAULT_TARGET_IMAGE_BYTES;
    }
    let proportional = max_bytes.saturating_mul(95) / 100;
    proportional.max(1).min(max_bytes)
}

pub(crate) fn replace_extension(name: &str, new_ext: &str) -> String {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment");
    format!("{stem}.{new_ext}")
}
