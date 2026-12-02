use std::fs;
use std::path::Path;
use std::process::Command;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ImageEncoder, Rgb, RgbImage, Rgba, RgbaImage};
use mango_media::{
    DEFAULT_MAX_IMAGE_BYTES, DEFAULT_MAX_VIDEO_BYTES, MediaError, compress_attachment,
    compress_image_bytes, compress_video_bytes, compress_video_file, extract_video_review,
    probe_video,
};
use tempfile::TempDir;

fn generate_high_entropy_rgb(width: u32, height: u32) -> RgbImage {
    let mut img = RgbImage::new(width, height);
    let mut state: u32 = 0x1234_5678;
    for y in 0..height {
        for x in 0..width {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let r = ((state >> 24) as u8).wrapping_add((x & 0xff) as u8);
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let g = ((state >> 24) as u8).wrapping_add((y & 0xff) as u8);
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let b = (state >> 24) as u8;
            img.put_pixel(x, y, Rgb([r, g, b]));
        }
    }
    img
}

fn generate_high_entropy_rgba(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let mut state: u32 = 0x9e37_79b9;
    for y in 0..height {
        for x in 0..width {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let r = (state >> 24) as u8;
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let g = (state >> 24) as u8;
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let b = (state >> 24) as u8;
            let a = if (x + y) % 5 == 0 { 128 } else { 255 };
            img.put_pixel(x, y, Rgba([r, g, b, a]));
        }
    }
    img
}

fn encode_fast_png_rgb(img: &RgbImage) -> Vec<u8> {
    let mut out = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgb8,
        )
        .expect("encode fast RGB PNG");
    out
}

fn encode_fast_png_rgba(img: &RgbaImage) -> Vec<u8> {
    let mut out = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgba8,
        )
        .expect("encode fast RGBA PNG");
    out
}

fn encode_jpeg(img: &RgbImage, quality: u8) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder.encode_image(img).expect("encode JPEG");
    out
}

fn has_ffmpeg_stack() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
        && Command::new("ffprobe")
            .arg("-version")
            .output()
            .is_ok_and(|out| out.status.success())
}

fn generate_test_video(path: &Path, width: u32, height: u32, duration_secs: u32, codec: &str) {
    let size = format!("{width}x{height}");
    let duration = duration_secs.to_string();
    let mut args = vec![
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=rate=24",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=44100",
        "-t",
        &duration,
        "-vf",
    ];
    let vf = format!("scale={size},noise=alls=14:allf=t");
    args.push(&vf);

    match codec {
        "raw_h264" => {
            args.extend([
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                "0",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
            ]);
        }
        _ => {
            args.extend([
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                "12",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
            ]);
        }
    }

    let path_str = path.to_str().expect("UTF-8 test video path");
    args.push(path_str);

    let output = Command::new("ffmpeg")
        .args(&args)
        .output()
        .expect("run ffmpeg to generate test video");
    assert!(
        output.status.success(),
        "ffmpeg test video generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn under_limit_video_and_image_pass_through_untouched() {
    let raw_video = vec![0x00, 0x00, 0x00, 0x18, b'f', b't', b'y', b'p', 1, 2, 3, 4];
    let video_res = compress_attachment(
        Some("clip.mov"),
        "video/quicktime",
        raw_video.clone(),
        Some(DEFAULT_MAX_VIDEO_BYTES),
    )
    .expect("under-limit video passes through");
    assert!(!video_res.compressed);
    assert_eq!(video_res.bytes, raw_video);
    assert_eq!(video_res.original_bytes, raw_video.len());
    assert_eq!(video_res.compressed_bytes, raw_video.len());
    assert_eq!(video_res.mime_type, "video/quicktime");
    assert_eq!(video_res.name.as_deref(), Some("clip.mov"));
    assert!(video_res.metadata.is_none());

    let raw_image = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7];
    let image_res = compress_attachment(
        Some("shot.png"),
        "image/png",
        raw_image.clone(),
        Some(DEFAULT_MAX_IMAGE_BYTES),
    )
    .expect("under-limit image passes through");
    assert!(!image_res.compressed);
    assert_eq!(image_res.bytes, raw_image);
    assert_eq!(image_res.original_bytes, raw_image.len());
    assert_eq!(image_res.compressed_bytes, raw_image.len());
    assert_eq!(image_res.mime_type, "image/png");
    assert_eq!(image_res.name.as_deref(), Some("shot.png"));
    assert!(image_res.metadata.is_none());
}

#[test]
fn oversized_video_over_12mb_compresses_cleanly_and_extracts_review() {
    if !has_ffmpeg_stack() {
        eprintln!("skipping video compression test: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = TempDir::new().expect("tempdir");
    let source_path = dir.path().join("oversized.mp4");
    generate_test_video(&source_path, 1280, 720, 4, "raw_h264");

    let source_len = fs::metadata(&source_path).expect("stat source").len() as usize;
    assert!(
        source_len > DEFAULT_MAX_VIDEO_BYTES,
        "expected generated test video > 12 MiB, got {source_len} bytes"
    );

    let compressed =
        compress_video_file(&source_path, DEFAULT_MAX_VIDEO_BYTES).expect("compress >12MB video");
    assert!(compressed.compressed);
    assert_eq!(compressed.original_bytes, source_len);
    assert_eq!(compressed.compressed_bytes, compressed.bytes.len());
    assert!(
        compressed.compressed_bytes <= DEFAULT_MAX_VIDEO_BYTES,
        "compressed size {} exceeded limit {}",
        compressed.compressed_bytes,
        DEFAULT_MAX_VIDEO_BYTES
    );
    assert_eq!(compressed.mime_type, "video/mp4");
    assert_eq!(compressed.name.as_deref(), Some("oversized.mp4"));

    let meta = compressed
        .metadata
        .as_ref()
        .expect("video metadata present");
    assert!(meta.summary.contains("Video:"));
    assert!(meta.summary.contains("compressed"));

    let out_path = dir.path().join("compressed.mp4");
    fs::write(&out_path, &compressed.bytes).expect("write compressed mp4");
    let probed = probe_video(&out_path).expect("ffprobe compressed mp4");
    assert_eq!(probed.width, 1280);
    assert_eq!(probed.height, 720);
    assert!(probed.duration_secs >= 3.5);
    assert!(probed.has_audio);
    assert!(
        probed.codec == "hevc" || probed.codec == "h264",
        "unexpected codec: {}",
        probed.codec
    );

    let review_dir = dir.path().join("review");
    let review = extract_video_review(&out_path, &review_dir).expect("extract video review");
    assert!(!review.keyframes.is_empty());
    assert!(review.keyframes.len() <= 4);
    for frame in &review.keyframes {
        let bytes = fs::read(frame).expect("read keyframe");
        assert!(bytes.len() > 100, "keyframe {:?} unexpectedly small", frame);
        assert_eq!(&bytes[0..2], &[0xff, 0xd8], "keyframe is not valid JPEG");
    }
    assert!(review.summary.contains("Video: 1280x720"));
    println!(
        "EVIDENCE_VIDEO: original={} compressed={} codec={} dims={}x{} keyframes={} summary={}",
        compressed.original_bytes,
        compressed.compressed_bytes,
        probed.codec,
        probed.width,
        probed.height,
        review.keyframes.len(),
        meta.summary
    );
}

#[test]
fn tight_budget_video_downscales_to_fit_target() {
    if !has_ffmpeg_stack() {
        eprintln!("skipping video downscale test: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = TempDir::new().expect("tempdir");
    let source_path = dir.path().join("fullhd.mp4");
    generate_test_video(&source_path, 1920, 1080, 4, "normal");

    let source_bytes = fs::read(&source_path).expect("read fullhd video");
    let budget = 220_000;
    assert!(
        source_bytes.len() > budget,
        "source {} should exceed tight budget {}",
        source_bytes.len(),
        budget
    );

    let compressed =
        compress_video_bytes(Some("fullhd.mov"), "video/quicktime", source_bytes, budget)
            .expect("tight-budget 1080p video compresses under budget");
    assert!(compressed.compressed);
    assert!(compressed.compressed_bytes <= budget);
    assert_eq!(compressed.name.as_deref(), Some("fullhd.mp4"));
    assert_eq!(compressed.mime_type, "video/mp4");

    let out_path = dir.path().join("fullhd_compressed.mp4");
    fs::write(&out_path, &compressed.bytes).expect("write compressed mp4");
    let probed = probe_video(&out_path).expect("probe downscaled mp4");
    assert!(
        probed.width < 1920,
        "expected downscale from 1920px under tight budget, got {}x{}",
        probed.width,
        probed.height
    );
    println!(
        "EVIDENCE_DOWNSCALE: original={} compressed={} dims={}x{} codec={} summary={}",
        compressed.original_bytes,
        compressed.compressed_bytes,
        probed.width,
        probed.height,
        probed.codec,
        compressed
            .metadata
            .as_ref()
            .map(|m| m.summary.as_str())
            .unwrap_or("")
    );
}

#[test]
fn oversized_png_and_jpeg_optimize_under_budget() {
    let rgb = generate_high_entropy_rgb(900, 600);
    let big_png = encode_fast_png_rgb(&rgb);
    let png_budget = 220_000;
    assert!(
        big_png.len() > png_budget,
        "test PNG {} should exceed budget {}",
        big_png.len(),
        png_budget
    );

    let png_res =
        compress_image_bytes(Some("screen.png"), "image/png", big_png.clone(), png_budget)
            .expect("compress oversized PNG");
    assert!(png_res.compressed);
    assert!(png_res.compressed_bytes <= png_budget);
    assert!(png_res.compressed_bytes < big_png.len());
    let decoded_png = image::load_from_memory(&png_res.bytes).expect("decode compressed image");
    assert!(decoded_png.width() > 0 && decoded_png.height() > 0);
    assert!(
        png_res
            .metadata
            .as_ref()
            .is_some_and(|m| m.summary.contains("Image:") && m.summary.contains("compressed"))
    );

    let big_jpeg = encode_jpeg(&rgb, 100);
    let jpeg_budget = 160_000;
    assert!(
        big_jpeg.len() > jpeg_budget,
        "test JPEG {} should exceed budget {}",
        big_jpeg.len(),
        jpeg_budget
    );

    let jpeg_res = compress_image_bytes(
        Some("photo.jpg"),
        "image/jpeg",
        big_jpeg.clone(),
        jpeg_budget,
    )
    .expect("compress oversized JPEG");
    assert!(jpeg_res.compressed);
    assert!(jpeg_res.compressed_bytes <= jpeg_budget);
    assert_eq!(jpeg_res.mime_type, "image/jpeg");
    assert_eq!(jpeg_res.name.as_deref(), Some("photo.jpg"));
    let decoded_jpeg = image::load_from_memory(&jpeg_res.bytes).expect("decode compressed JPEG");
    assert!(decoded_jpeg.width() > 0 && decoded_jpeg.height() > 0);

    let rgba = generate_high_entropy_rgba(640, 480);
    let big_alpha_png = encode_fast_png_rgba(&rgba);
    let alpha_budget = 150_000;
    assert!(big_alpha_png.len() > alpha_budget);
    let alpha_res = compress_image_bytes(
        Some("overlay.png"),
        "image/png",
        big_alpha_png,
        alpha_budget,
    )
    .expect("compress oversized transparent PNG");
    assert!(alpha_res.compressed);
    assert!(alpha_res.compressed_bytes <= alpha_budget);
    image::load_from_memory(&alpha_res.bytes).expect("decode compressed transparent image");
    println!(
        "EVIDENCE_IMAGES: png={}->{} jpeg={}->{} alpha_png={}->{}",
        png_res.original_bytes,
        png_res.compressed_bytes,
        jpeg_res.original_bytes,
        jpeg_res.compressed_bytes,
        alpha_res.original_bytes,
        alpha_res.compressed_bytes
    );
}

#[test]
fn tiny_budget_returns_still_too_large_with_exact_sizes() {
    let rgb = generate_high_entropy_rgb(400, 300);
    let big_jpeg = encode_jpeg(&rgb, 95);
    let orig_img_len = big_jpeg.len();
    let img_err = compress_image_bytes(Some("tiny.jpg"), "image/jpeg", big_jpeg, 128)
        .expect_err("128 byte budget must fail with StillTooLarge");
    match img_err {
        MediaError::StillTooLarge {
            original_bytes,
            compressed_bytes,
            max_bytes,
        } => {
            assert_eq!(original_bytes, orig_img_len);
            assert_eq!(max_bytes, 128);
            assert!(compressed_bytes > 128);
        }
        other => panic!("expected MediaError::StillTooLarge, got {other:?}"),
    }

    if !has_ffmpeg_stack() {
        eprintln!("skipping video StillTooLarge check: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = TempDir::new().expect("tempdir");
    let source_path = dir.path().join("short.mp4");
    generate_test_video(&source_path, 640, 360, 2, "normal");
    let video_bytes = fs::read(&source_path).expect("read short video");
    let orig_vid_len = video_bytes.len();
    let vid_err = compress_video_bytes(Some("short.mp4"), "video/mp4", video_bytes, 1_024)
        .expect_err("1 KB video budget must fail with StillTooLarge");
    match vid_err {
        MediaError::StillTooLarge {
            original_bytes,
            compressed_bytes,
            max_bytes,
        } => {
            assert_eq!(original_bytes, orig_vid_len);
            assert_eq!(max_bytes, 1_024);
            assert!(compressed_bytes > 1_024);
        }
        other => panic!("expected MediaError::StillTooLarge, got {other:?}"),
    }
}
