use std::fs;
use std::path::Path;

use serde::Deserialize;
use tempfile::TempDir;

use crate::tools::{
    ffmpeg_supports_encoder, find_binary, require_binary, run_command, stderr_excerpt,
};
use crate::{
    CompressedMedia, MediaError, MediaMetadata, VideoMetadata, VideoReview, format_video_summary,
    replace_extension, video_target_bytes,
};

const DOWNSCALE_EDGES: [u32; 4] = [1280, 960, 720, 480];
const MAX_KEYFRAMES: usize = 4;
const MAX_TRANSCRIPT_CHARS: usize = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VideoEncoder {
    Hevc,
    H264,
}

impl VideoEncoder {
    fn codec_name(self) -> &'static str {
        match self {
            Self::Hevc => "libx265",
            Self::H264 => "libx264",
        }
    }

    fn base_crf(self) -> u8 {
        match self {
            Self::Hevc => 24,
            Self::H264 => 23,
        }
    }

    fn max_crf(self) -> u8 {
        match self {
            Self::Hevc => 38,
            Self::H264 => 40,
        }
    }

    fn severe_bpp_floor(self) -> f64 {
        match self {
            Self::Hevc => 0.008,
            Self::H264 => 0.014,
        }
    }
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    avg_frame_rate: Option<String>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    size: Option<String>,
}

pub fn probe_video(path: &Path) -> Result<VideoMetadata, MediaError> {
    let ffprobe = require_binary("ffprobe")?;
    let path_str = path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 video path".to_owned()))?;
    let output = run_command(
        &ffprobe,
        "ffprobe",
        &[
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            path_str,
        ],
        None,
    )?;
    if !output.status.success() {
        return Err(MediaError::CommandFailed {
            tool: "ffprobe",
            detail: stderr_excerpt(&output.stderr),
        });
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|error| MediaError::InvalidMedia(format!("invalid ffprobe JSON: {error}")))?;

    let video_stream = parsed
        .streams
        .iter()
        .find(|stream| stream.codec_type.as_deref() == Some("video"))
        .ok_or_else(|| MediaError::InvalidMedia("no video stream found".to_owned()))?;

    let width = video_stream
        .width
        .filter(|&w| w > 0)
        .ok_or_else(|| MediaError::InvalidMedia("missing video width".to_owned()))?;
    let height = video_stream
        .height
        .filter(|&h| h > 0)
        .ok_or_else(|| MediaError::InvalidMedia("missing video height".to_owned()))?;
    let codec = video_stream
        .codec_name
        .clone()
        .unwrap_or_else(|| "unknown".to_owned());

    let fps = video_stream
        .avg_frame_rate
        .as_deref()
        .and_then(parse_frame_rate)
        .or_else(|| {
            video_stream
                .r_frame_rate
                .as_deref()
                .and_then(parse_frame_rate)
        })
        .unwrap_or(30.0);

    let duration_secs = parsed
        .format
        .as_ref()
        .and_then(|fmt| fmt.duration.as_deref())
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| {
            video_stream
                .duration
                .as_deref()
                .and_then(|s| s.parse::<f64>().ok())
        })
        .filter(|d| d.is_finite() && *d >= 0.0)
        .unwrap_or(0.0);

    let has_audio = parsed
        .streams
        .iter()
        .any(|stream| stream.codec_type.as_deref() == Some("audio"));

    let size_bytes = fs::metadata(path)
        .map(|meta| meta.len())
        .ok()
        .or_else(|| {
            parsed
                .format
                .as_ref()
                .and_then(|fmt| fmt.size.as_deref())
                .and_then(|s| s.parse::<u64>().ok())
        })
        .unwrap_or(0);

    Ok(VideoMetadata {
        duration_secs,
        width,
        height,
        codec,
        fps,
        has_audio,
        size_bytes,
    })
}

pub fn compress_video_bytes(
    name: Option<&str>,
    mime_type: &str,
    bytes: Vec<u8>,
    max_bytes: usize,
) -> Result<CompressedMedia, MediaError> {
    let original_bytes = bytes.len();
    if original_bytes <= max_bytes {
        return Ok(CompressedMedia {
            name: name.map(ToOwned::to_owned),
            mime_type: mime_type.to_owned(),
            bytes,
            original_bytes,
            compressed_bytes: original_bytes,
            compressed: false,
            metadata: None,
        });
    }

    let temp_dir = TempDir::new()?;
    let input_ext = extension_from_name_or_mime(name, mime_type);
    let input_path = temp_dir.path().join(format!("input.{input_ext}"));
    fs::write(&input_path, &bytes)?;

    compress_video_from_path(
        &input_path,
        name,
        original_bytes,
        max_bytes,
        temp_dir.path(),
    )
}

pub fn compress_video_file(path: &Path, max_bytes: usize) -> Result<CompressedMedia, MediaError> {
    let name = path.file_name().and_then(|n| n.to_str());
    let mime_type = mime_from_video_path(path);
    let bytes = fs::read(path)?;
    let original_bytes = bytes.len();
    if original_bytes <= max_bytes {
        return Ok(CompressedMedia {
            name: name.map(ToOwned::to_owned),
            mime_type: mime_type.to_owned(),
            bytes,
            original_bytes,
            compressed_bytes: original_bytes,
            compressed: false,
            metadata: None,
        });
    }

    let temp_dir = TempDir::new()?;
    compress_video_from_path(path, name, original_bytes, max_bytes, temp_dir.path())
}

fn compress_video_from_path(
    input_path: &Path,
    name: Option<&str>,
    original_bytes: usize,
    max_bytes: usize,
    work_dir: &Path,
) -> Result<CompressedMedia, MediaError> {
    #[cfg(target_os = "macos")]
    if find_binary("ffmpeg").is_none() || find_binary("ffprobe").is_none() {
        return crate::native::compress_with_avconvert(
            input_path,
            name,
            original_bytes,
            max_bytes,
            work_dir,
        );
    }
    let ffmpeg = require_binary("ffmpeg")?;
    let source_meta = probe_video(input_path)?;
    let target_bytes = video_target_bytes(max_bytes);
    let duration = source_meta.duration_secs.max(0.5);

    let preferred_encoder = if ffmpeg_supports_encoder(&ffmpeg, "libx265") {
        VideoEncoder::Hevc
    } else if ffmpeg_supports_encoder(&ffmpeg, "libx264") {
        VideoEncoder::H264
    } else {
        return Err(MediaError::CommandFailed {
            tool: "ffmpeg",
            detail: "neither libx265 nor libx264 encoder is available".to_owned(),
        });
    };

    let total_bps = (target_bytes as f64 * 8.0) / duration;
    let audio_bps = compute_audio_bitrate(source_meta.has_audio, duration, total_bps);
    let overhead_bps = (total_bps * 0.04).max(16_000.0);
    let mut video_bps =
        (total_bps - f64::from(audio_bps) - overhead_bps).clamp(48_000.0, 12_000_000.0);

    let passes = build_resolution_passes(&source_meta, video_bps, preferred_encoder);
    let mut encoder = preferred_encoder;
    let mut best_bytes: Option<usize> = None;

    for (attempt, max_edge) in passes.iter().copied().enumerate() {
        let crf = (encoder.base_crf() + (attempt as u8).saturating_mul(4)).min(encoder.max_crf());
        let bufsize_bps = if attempt == 0 {
            (video_bps * 2.0) as u64
        } else {
            video_bps as u64
        };
        let output_path = work_dir.join(format!("pass_{attempt}.mp4"));

        let encode_result = transcode_pass(
            &ffmpeg,
            input_path,
            &output_path,
            encoder,
            source_meta.width,
            source_meta.height,
            max_edge,
            crf,
            video_bps as u64,
            bufsize_bps,
            audio_bps,
            source_meta.has_audio,
        );

        let encode_result = match encode_result {
            Ok(()) => Ok(()),
            Err(_)
                if encoder == VideoEncoder::Hevc && ffmpeg_supports_encoder(&ffmpeg, "libx264") =>
            {
                encoder = VideoEncoder::H264;
                let fallback_crf =
                    (encoder.base_crf() + (attempt as u8).saturating_mul(4)).min(encoder.max_crf());
                transcode_pass(
                    &ffmpeg,
                    input_path,
                    &output_path,
                    encoder,
                    source_meta.width,
                    source_meta.height,
                    max_edge,
                    fallback_crf,
                    video_bps as u64,
                    bufsize_bps,
                    audio_bps,
                    source_meta.has_audio,
                )
            }
            Err(error) => Err(error),
        };

        encode_result?;

        let out_bytes = fs::read(&output_path)?;
        let out_len = out_bytes.len();
        best_bytes = Some(best_bytes.map_or(out_len, |prev| prev.min(out_len)));

        if out_len <= max_bytes {
            let final_meta = probe_video(&output_path).unwrap_or(VideoMetadata {
                size_bytes: out_len as u64,
                ..source_meta
            });
            let summary = format_video_summary(&final_meta, original_bytes, out_len);
            let output_name = name.map(|n| replace_extension(n, "mp4"));
            return Ok(CompressedMedia {
                name: output_name,
                mime_type: "video/mp4".to_owned(),
                bytes: out_bytes,
                original_bytes,
                compressed_bytes: out_len,
                compressed: true,
                metadata: Some(MediaMetadata {
                    summary,
                    video: Some(final_meta),
                    image: None,
                }),
            });
        }

        let overshoot_ratio = (target_bytes as f64) / (out_len.max(1) as f64);
        video_bps = (video_bps * overshoot_ratio * 0.85).max(32_000.0);
    }

    Err(MediaError::StillTooLarge {
        original_bytes,
        compressed_bytes: best_bytes.unwrap_or(original_bytes),
        max_bytes,
    })
}

pub fn extract_video_review(path: &Path, out_dir: &Path) -> Result<VideoReview, MediaError> {
    let ffmpeg = require_binary("ffmpeg")?;
    let metadata = probe_video(path)?;
    fs::create_dir_all(out_dir)?;

    let path_str = path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 video path".to_owned()))?;

    let timestamps = sample_timestamps(metadata.duration_secs);
    let mut keyframes = Vec::with_capacity(timestamps.len());

    for (index, ts) in timestamps.into_iter().enumerate() {
        let out_path = out_dir.join(format!("keyframe_{:02}.jpg", index + 1));
        let out_str = out_path
            .to_str()
            .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 keyframe path".to_owned()))?;
        let ts_arg = format!("{ts:.3}");
        let output = run_command(
            &ffmpeg,
            "ffmpeg",
            &[
                "-y",
                "-v",
                "error",
                "-ss",
                &ts_arg,
                "-i",
                path_str,
                "-frames:v",
                "1",
                "-vf",
                "scale='min(1280,iw)':-2",
                "-q:v",
                "3",
                out_str,
            ],
            None,
        )?;
        if output.status.success() && fs::metadata(&out_path).is_ok_and(|meta| meta.len() > 0) {
            keyframes.push(out_path);
        }
    }

    let transcript = if metadata.has_audio {
        extract_whisper_transcript(&ffmpeg, path)
    } else {
        None
    };

    let size = metadata.size_bytes as usize;
    let summary = format_video_summary(&metadata, size, size);

    Ok(VideoReview {
        metadata,
        keyframes,
        transcript,
        summary,
    })
}

#[allow(clippy::too_many_arguments)]
fn transcode_pass(
    ffmpeg: &Path,
    input_path: &Path,
    output_path: &Path,
    encoder: VideoEncoder,
    source_width: u32,
    source_height: u32,
    max_edge: Option<u32>,
    crf: u8,
    maxrate_bps: u64,
    bufsize_bps: u64,
    audio_bps: u32,
    has_audio: bool,
) -> Result<(), MediaError> {
    let input_str = input_path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 input path".to_owned()))?;
    let output_str = output_path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 output path".to_owned()))?;

    let crf_str = crf.to_string();
    let maxrate_str = format!("{}k", (maxrate_bps / 1000).max(32));
    let bufsize_str = format!("{}k", (bufsize_bps / 1000).max(64));
    let audio_str = format!("{}k", (audio_bps / 1000).max(32));

    let scale_filter = match max_edge {
        Some(edge) => Some(format!(
            "scale=w='if(gte(iw,ih),trunc(min(iw,{edge})/2)*2,-2)':h='if(gte(iw,ih),-2,trunc(min(ih,{edge})/2)*2)'"
        )),
        None if !source_width.is_multiple_of(2) || !source_height.is_multiple_of(2) => {
            Some("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_owned())
        }
        None => None,
    };

    let mut args: Vec<&str> = vec!["-y", "-v", "error", "-i", input_str, "-map", "0:v:0"];

    if has_audio && audio_bps > 0 {
        args.extend(["-map", "0:a:0?"]);
    }

    args.extend([
        "-c:v",
        encoder.codec_name(),
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        &crf_str,
        "-maxrate",
        &maxrate_str,
        "-bufsize",
        &bufsize_str,
    ]);

    if encoder == VideoEncoder::Hevc {
        args.extend(["-tag:v", "hvc1", "-x265-params", "log-level=error"]);
    }

    if let Some(ref vf) = scale_filter {
        args.extend(["-vf", vf]);
    }

    if has_audio && audio_bps > 0 {
        args.extend(["-c:a", "aac", "-b:a", &audio_str, "-ac", "2"]);
    } else {
        args.push("-an");
    }

    args.extend(["-movflags", "+faststart", output_str]);

    let output = run_command(ffmpeg, "ffmpeg", &args, None)?;
    if !output.status.success() {
        return Err(MediaError::CommandFailed {
            tool: "ffmpeg",
            detail: stderr_excerpt(&output.stderr),
        });
    }
    Ok(())
}

fn build_resolution_passes(
    meta: &VideoMetadata,
    video_bps: f64,
    encoder: VideoEncoder,
) -> Vec<Option<u32>> {
    let orig_max_edge = meta.width.max(meta.height);
    let fps = meta.fps.clamp(1.0, 60.0);

    let mut ladder: Vec<Option<u32>> = vec![None];
    for edge in DOWNSCALE_EDGES {
        if edge < orig_max_edge {
            ladder.push(Some(edge));
        }
    }

    let orig_bpp = bitrate_per_pixel(video_bps, meta.width, meta.height, fps);
    if orig_bpp < encoder.severe_bpp_floor() && ladder.len() > 1 {
        let start_idx = ladder
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, edge)| {
                let Some(edge) = edge else {
                    return false;
                };
                let (w, h) = scaled_dimensions(meta.width, meta.height, *edge);
                bitrate_per_pixel(video_bps, w, h, fps) >= encoder.severe_bpp_floor()
            })
            .map(|(idx, _)| idx)
            .unwrap_or(ladder.len() - 1);
        ladder = ladder.split_off(start_idx);
    }

    while ladder.len() < 3 {
        let last = *ladder.last().unwrap_or(&None);
        ladder.push(last);
    }

    ladder
}

fn bitrate_per_pixel(video_bps: f64, width: u32, height: u32, fps: f64) -> f64 {
    let pixels_per_sec = f64::from(width) * f64::from(height) * fps;
    if pixels_per_sec <= 0.0 {
        return 0.0;
    }
    video_bps / pixels_per_sec
}

fn scaled_dimensions(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= max_edge {
        return (width, height);
    }
    let scale = f64::from(max_edge) / f64::from(longest);
    let w = (((f64::from(width) * scale) as u32) / 2 * 2).max(2);
    let h = (((f64::from(height) * scale) as u32) / 2 * 2).max(2);
    (w, h)
}

fn compute_audio_bitrate(has_audio: bool, duration_secs: f64, total_bps: f64) -> u32 {
    if !has_audio {
        return 0;
    }
    if total_bps < 120_000.0 {
        32_000
    } else if duration_secs >= 180.0 || total_bps < 400_000.0 {
        64_000
    } else {
        96_000
    }
}

fn parse_frame_rate(raw: &str) -> Option<f64> {
    if let Some((num, den)) = raw.split_once('/') {
        let n = num.parse::<f64>().ok()?;
        let d = den.parse::<f64>().ok()?;
        if d > 0.0 && n > 0.0 && (n / d).is_finite() {
            return Some(n / d);
        }
        return None;
    }
    raw.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0)
}

fn sample_timestamps(duration_secs: f64) -> Vec<f64> {
    if duration_secs <= 0.0 || !duration_secs.is_finite() {
        return vec![0.0];
    }
    let count = if duration_secs < 1.0 {
        1
    } else if duration_secs < 2.0 {
        2
    } else if duration_secs < 3.0 {
        3
    } else {
        MAX_KEYFRAMES
    };

    (0..count)
        .map(|i| {
            let fraction = (i as f64 + 0.5) / (count as f64);
            (duration_secs * fraction).clamp(0.0, (duration_secs - 0.05).max(0.0))
        })
        .collect()
}

fn extract_whisper_transcript(ffmpeg: &Path, video_path: &Path) -> Option<String> {
    let whisper_cli = find_binary("whisper-cli");
    let whisper = find_binary("whisper");
    if whisper_cli.is_none() && whisper.is_none() {
        return None;
    }

    let temp_dir = TempDir::new().ok()?;
    let wav_path = temp_dir.path().join("audio.wav");
    let video_str = video_path.to_str()?;
    let wav_str = wav_path.to_str()?;

    let extract = run_command(
        ffmpeg,
        "ffmpeg",
        &[
            "-y", "-v", "error", "-i", video_str, "-vn", "-ac", "1", "-ar", "16000", wav_str,
        ],
        None,
    )
    .ok()?;
    if !extract.status.success() {
        return None;
    }

    if let Some(bin) = whisper_cli
        && let Ok(model) = std::env::var("WHISPER_MODEL")
    {
        let out = run_command(
            &bin,
            "whisper-cli",
            &["-m", &model, "-f", wav_str, "--no-timestamps", "-nt"],
            None,
        )
        .ok()?;
        if out.status.success() {
            return normalize_transcript(&String::from_utf8_lossy(&out.stdout));
        }
    }

    if let Some(bin) = whisper {
        let out_dir = temp_dir.path().to_str()?;
        let out = run_command(
            &bin,
            "whisper",
            &[
                wav_str,
                "--output_format",
                "txt",
                "--output_dir",
                out_dir,
                "--fp16",
                "False",
            ],
            None,
        )
        .ok()?;
        if out.status.success() {
            let txt_path = temp_dir.path().join("audio.txt");
            if let Ok(content) = fs::read_to_string(txt_path) {
                return normalize_transcript(&content);
            }
        }
    }

    None
}

fn normalize_transcript(raw: &str) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    if collapsed.chars().count() <= MAX_TRANSCRIPT_CHARS {
        return Some(collapsed);
    }
    let truncated: String = collapsed.chars().take(MAX_TRANSCRIPT_CHARS).collect();
    Some(format!("{truncated}..."))
}

fn extension_from_name_or_mime(name: Option<&str>, mime_type: &str) -> &'static str {
    if let Some(ext) = name
        .and_then(|n| Path::new(n).extension())
        .and_then(|e| e.to_str())
    {
        match ext.to_ascii_lowercase().as_str() {
            "mp4" | "m4v" => return "mp4",
            "mov" => return "mov",
            "webm" => return "webm",
            "mkv" => return "mkv",
            "avi" => return "avi",
            _ => {}
        }
    }
    match mime_type.to_ascii_lowercase().as_str() {
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "video/x-matroska" => "mkv",
        "video/x-msvideo" => "avi",
        _ => "mp4",
    }
}

fn mime_from_video_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        _ => "video/mp4",
    }
}
