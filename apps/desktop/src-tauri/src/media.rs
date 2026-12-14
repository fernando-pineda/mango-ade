use serde::Serialize;
#[cfg(mobile)]
use tauri::{AppHandle, Runtime};

use crate::place::CommandError;

#[cfg(any(mobile, test))]
const DEFAULT_MAX_VIDEO_BYTES: usize = 256 * 1024 * 1024;
#[cfg(any(mobile, test))]
const DEFAULT_MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentRequest {
    pub name: Option<String>,
    pub mime_type: String,
    pub max_bytes: Option<usize>,
}

impl AttachmentRequest {
    pub fn from_headers(headers: &tauri::http::HeaderMap) -> Result<Self, CommandError> {
        let header = |name: &'static str| -> Result<Option<&str>, CommandError> {
            headers
                .get(name)
                .map(|value| value.to_str().map_err(|_| CommandError::BadInput(name)))
                .transpose()
        };
        Ok(Self {
            name: header("mango-name")?
                .map(|name| {
                    percent_encoding::percent_decode_str(name)
                        .decode_utf8()
                        .map(String::from)
                        .map_err(|_| CommandError::BadInput("mango-name must be UTF-8"))
                })
                .transpose()?,
            mime_type: header("mango-mime-type")?
                .ok_or(CommandError::BadInput("mango-mime-type"))?
                .to_owned(),
            max_bytes: header("mango-max-bytes")?
                .map(|value| {
                    value
                        .parse()
                        .map_err(|_| CommandError::BadInput("mango-max-bytes must be a number"))
                })
                .transpose()?,
        })
    }
}

#[cfg(any(mobile, test))]
impl AttachmentRequest {
    fn is_video(&self) -> bool {
        self.mime_type
            .trim()
            .to_ascii_lowercase()
            .starts_with("video/")
    }

    fn limit(&self) -> Option<usize> {
        let normalized = self.mime_type.trim().to_ascii_lowercase();
        self.max_bytes.or(if normalized.starts_with("video/") {
            Some(DEFAULT_MAX_VIDEO_BYTES)
        } else if normalized.starts_with("image/") {
            Some(DEFAULT_MAX_IMAGE_BYTES)
        } else {
            None
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMetadataDto {
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
    pub fps: f64,
    pub has_audio: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadataDto {
    pub width: u32,
    pub height: u32,
    pub format: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMetadataDto {
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoMetadataDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<ImageMetadataDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressedAttachmentDto {
    pub name: Option<String>,
    pub mime_type: String,
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub compressed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<AttachmentMetadataDto>,
}

pub fn frame(header: &impl Serialize, bytes: &[u8]) -> Result<Vec<u8>, CommandError> {
    let header = serde_json::to_vec(header)
        .map_err(|error| CommandError::Refused(format!("media header not encoded: {error}")))?;
    let header_len = u32::try_from(header.len())
        .map_err(|_| CommandError::Refused("media header too large".to_owned()))?;
    let mut frame = Vec::with_capacity(4 + header.len() + bytes.len());
    frame.extend_from_slice(&header_len.to_be_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(bytes);
    Ok(frame)
}

impl CompressedAttachmentDto {
    pub fn into_frame(self) -> Result<Vec<u8>, CommandError> {
        frame(&self, &self.bytes)
    }

    #[cfg(any(mobile, test))]
    fn unchanged(request: AttachmentRequest, bytes: Vec<u8>) -> Self {
        let original_bytes = bytes.len();
        Self {
            name: request.name,
            mime_type: request.mime_type,
            bytes,
            original_bytes,
            compressed_bytes: original_bytes,
            compressed: false,
            metadata: None,
        }
    }
}

#[cfg(desktop)]
pub async fn compress_attachment(
    request: AttachmentRequest,
    bytes: &[u8],
) -> Result<CompressedAttachmentDto, CommandError> {
    let bytes = bytes.to_vec();
    let result = tokio::task::spawn_blocking(move || {
        mango_media::compress_attachment(
            request.name.as_deref(),
            &request.mime_type,
            bytes,
            request.max_bytes,
        )
    })
    .await
    .map_err(|error| CommandError::Refused(format!("compression task failed: {error}")))?
    .map_err(|error| CommandError::Refused(error.to_string()))?;

    Ok(CompressedAttachmentDto {
        name: result.name,
        mime_type: result.mime_type,
        bytes: result.bytes,
        original_bytes: result.original_bytes,
        compressed_bytes: result.compressed_bytes,
        compressed: result.compressed,
        metadata: result.metadata.map(|meta| AttachmentMetadataDto {
            summary: meta.summary,
            video: meta.video.map(|video| VideoMetadataDto {
                duration_secs: video.duration_secs,
                width: video.width,
                height: video.height,
                codec: video.codec,
                fps: video.fps,
                has_audio: video.has_audio,
                size_bytes: video.size_bytes,
            }),
            image: meta.image.map(|image| ImageMetadataDto {
                width: image.width,
                height: image.height,
                format: image.format,
            }),
        }),
    })
}

#[cfg(any(mobile, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OnDevice {
    Unchanged,
    CompressVideo(usize),
    Refuse(usize),
}

#[cfg(any(mobile, test))]
fn on_device(request: &AttachmentRequest, len: usize, video_encoder: bool) -> OnDevice {
    match request.limit() {
        Some(limit) if len > limit && video_encoder && request.is_video() => {
            OnDevice::CompressVideo(limit)
        }
        Some(limit) if len > limit => OnDevice::Refuse(limit),
        _ => OnDevice::Unchanged,
    }
}

#[cfg(mobile)]
pub async fn compress_attachment<R: Runtime>(
    app: &AppHandle<R>,
    request: AttachmentRequest,
    bytes: &[u8],
) -> Result<CompressedAttachmentDto, CommandError> {
    match on_device(&request, bytes.len(), cfg!(target_os = "ios")) {
        OnDevice::Unchanged => Ok(CompressedAttachmentDto::unchanged(request, bytes.to_vec())),
        OnDevice::CompressVideo(limit) => {
            compress_video_on_device(app, request, bytes, limit).await
        }
        OnDevice::Refuse(limit) => Err(CommandError::Refused(format!(
            "attachment exceeds {limit} byte limit ({} bytes); compression requires a desktop or daemon host",
            bytes.len()
        ))),
    }
}

#[cfg(mobile)]
async fn compress_video_on_device<R: Runtime>(
    app: &AppHandle<R>,
    request: AttachmentRequest,
    bytes: &[u8],
    limit: usize,
) -> Result<CompressedAttachmentDto, CommandError> {
    use tauri_plugin_mango_media::MangoMediaExt;

    let work = ScratchDir::new().map_err(io_refused)?;
    let input = work.0.join(format!(
        "input.{}",
        video_extension(request.name.as_deref(), &request.mime_type)
    ));
    let output = work.0.join("output.mp4");
    tokio::task::block_in_place(|| std::fs::write(&input, bytes)).map_err(io_refused)?;

    let app = app.clone();
    let (info, compressed) = tokio::task::spawn_blocking(move || {
        let info = app
            .mango_media()
            .compress_video(&input, &output, limit as u64)
            .map_err(|error| CommandError::Refused(error.to_string()))?;
        let compressed = std::fs::read(&output).map_err(io_refused)?;
        Ok::<_, CommandError>((info, compressed))
    })
    .await
    .map_err(|error| CommandError::Refused(format!("compression task failed: {error}")))??;
    drop(work);

    let video = VideoMetadataDto {
        duration_secs: info.duration_secs,
        width: info.width,
        height: info.height,
        codec: info.codec,
        fps: info.fps,
        has_audio: info.has_audio,
        size_bytes: compressed.len() as u64,
    };
    Ok(CompressedAttachmentDto {
        name: request.name.as_deref().map(mp4_name),
        mime_type: "video/mp4".to_owned(),
        original_bytes: bytes.len(),
        compressed_bytes: compressed.len(),
        compressed: true,
        metadata: Some(AttachmentMetadataDto {
            summary: video_summary(&video, bytes.len()),
            video: Some(video),
            image: None,
        }),
        bytes: compressed,
    })
}

#[cfg(any(mobile, test))]
const SCRATCH_PREFIX: &str = "mango-media-";

#[cfg(any(mobile, test))]
fn is_stale_scratch(name: &str, pid: u32) -> bool {
    name.strip_prefix(SCRATCH_PREFIX)
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(owner, _)| owner != pid.to_string())
}

#[cfg(mobile)]
struct ScratchDir(std::path::PathBuf);

#[cfg(mobile)]
impl ScratchDir {
    fn new() -> std::io::Result<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir();
        let pid = std::process::id();
        for entry in std::fs::read_dir(&root)?.flatten() {
            if entry
                .file_name()
                .to_str()
                .is_some_and(|name| is_stale_scratch(name, pid))
                && let Err(error) = std::fs::remove_dir_all(entry.path())
            {
                eprintln!("stale media scratch not removed: {error}");
            }
        }
        let path = root.join(format!(
            "{SCRATCH_PREFIX}{pid}-{}",
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path)?;
        Ok(Self(path))
    }
}

#[cfg(mobile)]
impl Drop for ScratchDir {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0) {
            eprintln!("media scratch not removed: {error}");
        }
    }
}

#[cfg(mobile)]
fn io_refused(error: std::io::Error) -> CommandError {
    CommandError::Refused(format!(
        "the video could not be staged on this device: {error}"
    ))
}

#[cfg(any(mobile, test))]
fn video_extension(name: Option<&str>, mime_type: &str) -> &'static str {
    let from_name = name
        .and_then(|name| std::path::Path::new(name).extension())
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    match from_name.as_deref() {
        Some("mov") => "mov",
        Some("m4v") => "m4v",
        Some("mp4") => "mp4",
        _ if mime_type.eq_ignore_ascii_case("video/quicktime") => "mov",
        _ => "mp4",
    }
}

#[cfg(any(mobile, test))]
fn mp4_name(name: &str) -> String {
    let stem = std::path::Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or("video");
    format!("{stem}.mp4")
}

#[cfg(any(mobile, test))]
fn video_summary(video: &VideoMetadataDto, original_bytes: usize) -> String {
    const MIB: f64 = 1024.0 * 1024.0;
    format!(
        "Video: {}x{}, {:.1}s, compressed {:.1} MB -> {:.1} MB",
        video.width,
        video.height,
        video.duration_secs,
        original_bytes as f64 / MIB,
        video.size_bytes as f64 / MIB,
    )
}

#[cfg(test)]
mod tests {
    use tauri::http::{HeaderMap, HeaderValue};

    use super::{
        AttachmentRequest, CompressedAttachmentDto, DEFAULT_MAX_IMAGE_BYTES,
        DEFAULT_MAX_VIDEO_BYTES, OnDevice, VideoMetadataDto, is_stale_scratch, mp4_name, on_device,
        video_extension, video_summary,
    };

    fn headers(pairs: &[(&'static str, &[u8])]) -> HeaderMap {
        pairs
            .iter()
            .map(|(name, value)| {
                (
                    tauri::http::HeaderName::from_static(name),
                    HeaderValue::from_bytes(value).expect("valid header bytes"),
                )
            })
            .collect()
    }

    #[test]
    fn request_headers_decode_a_percent_encoded_name_and_the_limit() {
        let parsed = AttachmentRequest::from_headers(&headers(&[
            ("mango-name", b"Grabaci%C3%B3n%20de%20pantalla.MOV"),
            ("mango-mime-type", b"video/quicktime"),
            ("mango-max-bytes", b"12582912"),
        ]))
        .expect("headers parse");
        assert_eq!(
            parsed,
            AttachmentRequest {
                name: Some("Grabación de pantalla.MOV".to_owned()),
                mime_type: "video/quicktime".to_owned(),
                max_bytes: Some(12_582_912),
            }
        );
        let bare = AttachmentRequest::from_headers(&headers(&[("mango-mime-type", b"image/png")]))
            .expect("optional headers may be absent");
        assert_eq!(bare.name, None);
        assert_eq!(bare.max_bytes, None);
    }

    #[test]
    fn request_headers_reject_malformed_values() {
        let error = |pairs: &[(&'static str, &[u8])]| {
            AttachmentRequest::from_headers(&headers(pairs))
                .expect_err("malformed headers are refused")
                .to_string()
        };
        assert_eq!(
            error(&[("mango-name", b"a.mov")]),
            "malformed input request: mango-mime-type"
        );
        assert_eq!(
            error(&[
                ("mango-name", b"%FF.mov"),
                ("mango-mime-type", b"video/mp4")
            ]),
            "malformed input request: mango-name must be UTF-8"
        );
        assert_eq!(
            error(&[
                ("mango-mime-type", b"video/mp4"),
                ("mango-max-bytes", b"12 MB")
            ]),
            "malformed input request: mango-max-bytes must be a number"
        );
    }

    #[test]
    fn on_device_compresses_only_oversized_videos_where_an_encoder_exists() {
        let video = request("clip.mov", "video/quicktime", Some(10));
        let image = request("shot.png", "image/png", Some(10));
        assert_eq!(on_device(&video, 10, true), OnDevice::Unchanged);
        assert_eq!(on_device(&video, 11, true), OnDevice::CompressVideo(10));
        assert_eq!(on_device(&video, 11, false), OnDevice::Refuse(10));
        assert_eq!(on_device(&image, 11, true), OnDevice::Refuse(10));
        assert_eq!(
            on_device(
                &request("notes.pdf", "application/pdf", None),
                usize::MAX,
                true
            ),
            OnDevice::Unchanged
        );
    }

    #[test]
    fn only_scratch_dirs_of_other_processes_are_stale() {
        assert!(is_stale_scratch("mango-media-41-0", 42));
        assert!(!is_stale_scratch("mango-media-42-3", 42));
        assert!(!is_stale_scratch("mango-other-41-0", 42));
        assert!(!is_stale_scratch("mango-media-41", 42));
    }

    fn request(name: &str, mime_type: &str, max_bytes: Option<usize>) -> AttachmentRequest {
        AttachmentRequest {
            name: Some(name.to_owned()),
            mime_type: mime_type.to_owned(),
            max_bytes,
        }
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn compress_attachment_passes_through_under_limit() {
        let payload = [1_u8, 2, 3, 4, 5];
        let dto =
            super::compress_attachment(request("note.png", "image/png", Some(1024)), &payload)
                .await
                .expect("under-limit attachment succeeds");

        assert!(!dto.compressed);
        assert_eq!(dto.bytes, payload);
        assert_eq!(dto.original_bytes, 5);
        assert_eq!(dto.compressed_bytes, 5);
    }

    #[test]
    fn frame_carries_a_camel_case_header_then_the_raw_bytes() {
        let payload = vec![9_u8, 8, 7];
        let frame = CompressedAttachmentDto::unchanged(
            request("note.png", "image/png", None),
            payload.clone(),
        )
        .into_frame()
        .expect("frame encodes");

        let header_len = u32::from_be_bytes(frame[..4].try_into().expect("length prefix")) as usize;
        let header: serde_json::Value =
            serde_json::from_slice(&frame[4..4 + header_len]).expect("header is JSON");
        assert_eq!(&frame[4 + header_len..], payload.as_slice());
        assert_eq!(header["name"], "note.png");
        assert_eq!(header["mimeType"], "image/png");
        assert_eq!(header["originalBytes"], 3);
        assert_eq!(header["compressedBytes"], 3);
        assert_eq!(header["compressed"], false);
        assert!(header.get("bytes").is_none());
        assert!(header.get("metadata").is_none());
    }

    #[test]
    fn limit_defaults_by_media_kind_and_honours_the_caller() {
        assert_eq!(
            request("a.mov", "video/quicktime", None).limit(),
            Some(DEFAULT_MAX_VIDEO_BYTES)
        );
        assert_eq!(
            request("a.png", " IMAGE/PNG ", None).limit(),
            Some(DEFAULT_MAX_IMAGE_BYTES)
        );
        assert_eq!(request("a.pdf", "application/pdf", None).limit(), None);
        assert_eq!(request("a.mp4", "video/mp4", Some(42)).limit(), Some(42));
        assert!(request("a.mp4", "Video/MP4", None).is_video());
        assert!(!request("a.png", "image/png", None).is_video());
    }

    #[test]
    fn staged_input_keeps_a_container_extension_avfoundation_reads() {
        assert_eq!(
            video_extension(Some("ScreenRecording.MOV"), "video/mp4"),
            "mov"
        );
        assert_eq!(video_extension(Some("clip.m4v"), "video/mp4"), "m4v");
        assert_eq!(video_extension(Some("clip"), "video/quicktime"), "mov");
        assert_eq!(video_extension(None, "video/mp4"), "mp4");
    }

    #[test]
    fn output_name_and_summary_describe_the_mp4() {
        assert_eq!(
            mp4_name("ScreenRecording 2026.MOV"),
            "ScreenRecording 2026.mp4"
        );
        assert_eq!(mp4_name(".mov"), ".mov.mp4");
        let video = VideoMetadataDto {
            duration_secs: 42.25,
            width: 590,
            height: 1280,
            codec: "h264".to_owned(),
            fps: 30.0,
            has_audio: true,
            size_bytes: 10 * 1024 * 1024,
        };
        assert_eq!(
            video_summary(&video, 200 * 1024 * 1024),
            "Video: 590x1280, 42.2s, compressed 200.0 MB -> 10.0 MB"
        );
    }
}
