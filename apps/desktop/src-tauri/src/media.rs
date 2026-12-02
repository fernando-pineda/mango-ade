use serde::Serialize;

use crate::place::CommandError;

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
    pub bytes: Vec<u8>,
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub compressed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<AttachmentMetadataDto>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn compress_attachment(
    name: Option<String>,
    mime_type: String,
    bytes: Vec<u8>,
    max_bytes: Option<usize>,
) -> Result<CompressedAttachmentDto, CommandError> {
    let result = tokio::task::spawn_blocking(move || {
        mango_media::compress_attachment(name.as_deref(), &mime_type, bytes, max_bytes)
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

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn compress_attachment(
    name: Option<String>,
    mime_type: String,
    bytes: Vec<u8>,
    max_bytes: Option<usize>,
) -> Result<CompressedAttachmentDto, CommandError> {
    const DEFAULT_MAX_VIDEO_BYTES: usize = 12 * 1024 * 1024;
    const DEFAULT_MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

    let original_bytes = bytes.len();
    let normalized = mime_type.trim().to_ascii_lowercase();
    let limit = max_bytes.or_else(|| {
        if normalized.starts_with("video/") {
            Some(DEFAULT_MAX_VIDEO_BYTES)
        } else if normalized.starts_with("image/") {
            Some(DEFAULT_MAX_IMAGE_BYTES)
        } else {
            None
        }
    });

    if let Some(limit) = limit
        && original_bytes > limit
    {
        return Err(CommandError::Refused(format!(
            "attachment exceeds {limit} byte limit ({original_bytes} bytes); compression requires a desktop or daemon host"
        )));
    }

    Ok(CompressedAttachmentDto {
        name,
        mime_type,
        bytes,
        original_bytes,
        compressed_bytes: original_bytes,
        compressed: false,
        metadata: None,
    })
}

#[cfg(test)]
mod tests {
    use super::compress_attachment;

    #[tokio::test]
    async fn compress_attachment_passes_through_under_limit_with_camel_case_dto() {
        let payload = vec![1_u8, 2, 3, 4, 5];
        let dto = compress_attachment(
            Some("note.png".to_owned()),
            "image/png".to_owned(),
            payload.clone(),
            Some(1024),
        )
        .await
        .expect("under-limit attachment succeeds");

        assert!(!dto.compressed);
        assert_eq!(dto.bytes, payload);
        assert_eq!(dto.original_bytes, 5);
        assert_eq!(dto.compressed_bytes, 5);

        let json = serde_json::to_value(&dto).expect("serialize DTO");
        assert_eq!(json["name"], "note.png");
        assert_eq!(json["mimeType"], "image/png");
        assert_eq!(json["originalBytes"], 5);
        assert_eq!(json["compressedBytes"], 5);
        assert_eq!(json["compressed"], false);
        assert!(json.get("metadata").is_none());
    }
}
