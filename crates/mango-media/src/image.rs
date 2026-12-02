use std::fs;
use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageEncoder, ImageFormat, Rgb, RgbImage};

use crate::tools::{find_binary, run_command};
use crate::{
    CompressedMedia, ImageMetadata, MediaError, MediaMetadata, format_image_summary,
    image_target_bytes, replace_extension,
};

const ORIGINAL_JPEG_QUALITIES: [u8; 6] = [92, 85, 78, 70, 60, 50];
const SCALED_JPEG_QUALITIES: [u8; 4] = [82, 72, 62, 50];
const SCALE_FACTORS: [f32; 6] = [0.85, 0.70, 0.55, 0.40, 0.25, 0.15];
const MIN_SCALED_EDGE: u32 = 32;

struct EncodedCandidate {
    bytes: Vec<u8>,
    mime_type: &'static str,
    extension: &'static str,
    format: &'static str,
    width: u32,
    height: u32,
}

pub fn compress_image_bytes(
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

    let target_bytes = image_target_bytes(max_bytes);
    let detected = image::guess_format(&bytes)
        .ok()
        .or_else(|| format_from_mime(mime_type));

    let mut best: Option<EncodedCandidate> = None;

    if detected == Some(ImageFormat::Png)
        && let Some(candidate) = try_lossless_png_tools(&bytes, &mut best, target_bytes)
    {
        return Ok(finalize_candidate(
            candidate,
            name,
            mime_type,
            original_bytes,
        ));
    }

    if detected == Some(ImageFormat::Jpeg)
        && let Some(candidate) = try_lossless_jpeg_tools(&bytes, &mut best, target_bytes)
    {
        return Ok(finalize_candidate(
            candidate,
            name,
            mime_type,
            original_bytes,
        ));
    }

    let decoded = image::load_from_memory(&bytes)
        .map_err(|error| MediaError::InvalidMedia(format!("failed to decode image: {error}")))?;
    let (orig_w, orig_h) = decoded.dimensions();
    let has_alpha = image_has_transparency(&decoded);

    if has_alpha {
        if let Some(candidate) =
            optimize_transparent(&decoded, orig_w, orig_h, target_bytes, max_bytes, &mut best)?
        {
            return Ok(finalize_candidate(
                candidate,
                name,
                mime_type,
                original_bytes,
            ));
        }
    } else if let Some(candidate) =
        optimize_opaque(&decoded, orig_w, orig_h, target_bytes, &mut best)?
    {
        return Ok(finalize_candidate(
            candidate,
            name,
            mime_type,
            original_bytes,
        ));
    }

    if let Some(candidate) = best {
        if candidate.bytes.len() <= max_bytes {
            return Ok(finalize_candidate(
                candidate,
                name,
                mime_type,
                original_bytes,
            ));
        }
        return Err(MediaError::StillTooLarge {
            original_bytes,
            compressed_bytes: candidate.bytes.len(),
            max_bytes,
        });
    }

    Err(MediaError::StillTooLarge {
        original_bytes,
        compressed_bytes: original_bytes,
        max_bytes,
    })
}

pub fn compress_image_file(path: &Path, max_bytes: usize) -> Result<CompressedMedia, MediaError> {
    let name = path.file_name().and_then(|n| n.to_str());
    let mime_type = mime_from_image_path(path);
    let bytes = fs::read(path)?;
    compress_image_bytes(name, mime_type, bytes, max_bytes)
}

fn try_lossless_png_tools(
    bytes: &[u8],
    best: &mut Option<EncodedCandidate>,
    target_bytes: usize,
) -> Option<EncodedCandidate> {
    let dims = image::load_from_memory(bytes)
        .ok()
        .map(|img| img.dimensions());

    if let Some(oxipng) = find_binary("oxipng")
        && let Ok(out) = run_command(
            &oxipng,
            "oxipng",
            &["-o", "4", "--strip", "safe", "--stdout", "-"],
            Some(bytes),
        )
        && out.status.success()
        && !out.stdout.is_empty()
    {
        let (width, height) = dims.unwrap_or((0, 0));
        let candidate = EncodedCandidate {
            bytes: out.stdout,
            mime_type: "image/png",
            extension: "png",
            format: "png",
            width,
            height,
        };
        if let Some(hit) = record_candidate(best, candidate, target_bytes) {
            return Some(hit);
        }
    }

    if let Some(pngquant) = find_binary("pngquant")
        && let Ok(out) = run_command(
            &pngquant,
            "pngquant",
            &["--quality=80-98", "--speed", "3", "-"],
            Some(bytes),
        )
        && out.status.success()
        && !out.stdout.is_empty()
    {
        let (width, height) = dims.unwrap_or((0, 0));
        let candidate = EncodedCandidate {
            bytes: out.stdout,
            mime_type: "image/png",
            extension: "png",
            format: "png",
            width,
            height,
        };
        if let Some(hit) = record_candidate(best, candidate, target_bytes) {
            return Some(hit);
        }
    }

    None
}

fn try_lossless_jpeg_tools(
    bytes: &[u8],
    best: &mut Option<EncodedCandidate>,
    target_bytes: usize,
) -> Option<EncodedCandidate> {
    let jpegtran = find_binary("jpegtran")?;
    let out = run_command(
        &jpegtran,
        "jpegtran",
        &["-copy", "none", "-optimize", "-progressive"],
        Some(bytes),
    )
    .ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    let (width, height) = image::load_from_memory(&out.stdout)
        .ok()
        .map(|img| img.dimensions())
        .unwrap_or((0, 0));
    let candidate = EncodedCandidate {
        bytes: out.stdout,
        mime_type: "image/jpeg",
        extension: "jpg",
        format: "jpeg",
        width,
        height,
    };
    record_candidate(best, candidate, target_bytes)
}

fn optimize_opaque(
    img: &DynamicImage,
    orig_w: u32,
    orig_h: u32,
    target_bytes: usize,
    best: &mut Option<EncodedCandidate>,
) -> Result<Option<EncodedCandidate>, MediaError> {
    let rgb = img.to_rgb8();
    for quality in ORIGINAL_JPEG_QUALITIES {
        let encoded = encode_jpeg_rgb(&rgb, quality)?;
        let candidate = EncodedCandidate {
            bytes: encoded,
            mime_type: "image/jpeg",
            extension: "jpg",
            format: "jpeg",
            width: orig_w,
            height: orig_h,
        };
        if let Some(hit) = record_candidate(best, candidate, target_bytes) {
            return Ok(Some(hit));
        }
    }

    for scale in SCALE_FACTORS {
        let Some((w, h)) = scaled_dims(orig_w, orig_h, scale) else {
            continue;
        };
        let resized = img.resize_exact(w, h, FilterType::Lanczos3).to_rgb8();
        for quality in SCALED_JPEG_QUALITIES {
            let encoded = encode_jpeg_rgb(&resized, quality)?;
            let candidate = EncodedCandidate {
                bytes: encoded,
                mime_type: "image/jpeg",
                extension: "jpg",
                format: "jpeg",
                width: w,
                height: h,
            };
            if let Some(hit) = record_candidate(best, candidate, target_bytes) {
                return Ok(Some(hit));
            }
        }
    }

    Ok(None)
}

fn optimize_transparent(
    img: &DynamicImage,
    orig_w: u32,
    orig_h: u32,
    target_bytes: usize,
    max_bytes: usize,
    best: &mut Option<EncodedCandidate>,
) -> Result<Option<EncodedCandidate>, MediaError> {
    let encoded = encode_best_png(img)?;
    let candidate = EncodedCandidate {
        bytes: encoded,
        mime_type: "image/png",
        extension: "png",
        format: "png",
        width: orig_w,
        height: orig_h,
    };
    if let Some(hit) = record_candidate(best, candidate, target_bytes) {
        return Ok(Some(hit));
    }

    for scale in SCALE_FACTORS {
        let Some((w, h)) = scaled_dims(orig_w, orig_h, scale) else {
            continue;
        };
        let resized = img.resize_exact(w, h, FilterType::Lanczos3);
        let encoded = encode_best_png(&resized)?;
        let candidate = EncodedCandidate {
            bytes: encoded,
            mime_type: "image/png",
            extension: "png",
            format: "png",
            width: w,
            height: h,
        };
        if let Some(hit) = record_candidate(best, candidate, target_bytes) {
            return Ok(Some(hit));
        }
    }

    if best.as_ref().is_some_and(|c| c.bytes.len() <= max_bytes) {
        return Ok(None);
    }

    for scale in [0.55_f32, 0.40, 0.25, 0.15] {
        let Some((w, h)) = scaled_dims(orig_w, orig_h, scale) else {
            continue;
        };
        let resized = img.resize_exact(w, h, FilterType::Lanczos3);
        let flattened = flatten_onto_white(&resized);
        for quality in [72_u8, 60, 50] {
            let encoded = encode_jpeg_rgb(&flattened, quality)?;
            let candidate = EncodedCandidate {
                bytes: encoded,
                mime_type: "image/jpeg",
                extension: "jpg",
                format: "jpeg",
                width: w,
                height: h,
            };
            if let Some(hit) = record_candidate(best, candidate, target_bytes) {
                return Ok(Some(hit));
            }
        }
    }

    Ok(None)
}

fn encode_jpeg_rgb(rgb: &RgbImage, quality: u8) -> Result<Vec<u8>, MediaError> {
    if let Some(cjpeg) = find_binary("cjpeg") {
        let ppm = encode_binary_ppm(rgb);
        let quality_str = quality.to_string();
        if let Ok(out) = run_command(
            &cjpeg,
            "cjpeg",
            &["-quality", &quality_str, "-optimize", "-progressive"],
            Some(&ppm),
        ) && out.status.success()
            && !out.stdout.is_empty()
        {
            return Ok(out.stdout);
        }
    }

    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder
        .encode_image(rgb)
        .map_err(|error| MediaError::InvalidMedia(format!("JPEG encode failed: {error}")))?;
    Ok(out)
}

fn encode_binary_ppm(rgb: &RgbImage) -> Vec<u8> {
    let header = format!("P6\n{} {}\n255\n", rgb.width(), rgb.height());
    let raw = rgb.as_raw();
    let mut ppm = Vec::with_capacity(header.len() + raw.len());
    ppm.extend_from_slice(header.as_bytes());
    ppm.extend_from_slice(raw);
    ppm
}

fn encode_best_png(img: &DynamicImage) -> Result<Vec<u8>, MediaError> {
    let rgba = img.to_rgba8();
    let mut out = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Best, PngFilterType::Adaptive);
    encoder
        .write_image(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|error| MediaError::InvalidMedia(format!("PNG encode failed: {error}")))?;

    if let Some(pngquant) = find_binary("pngquant")
        && let Ok(quant) = run_command(
            &pngquant,
            "pngquant",
            &["--quality=80-98", "--speed", "3", "-"],
            Some(&out),
        )
        && quant.status.success()
        && !quant.stdout.is_empty()
        && quant.stdout.len() < out.len()
    {
        return Ok(quant.stdout);
    }

    if let Some(oxipng) = find_binary("oxipng")
        && let Ok(opt) = run_command(
            &oxipng,
            "oxipng",
            &["-o", "4", "--strip", "safe", "--stdout", "-"],
            Some(&out),
        )
        && opt.status.success()
        && !opt.stdout.is_empty()
        && opt.stdout.len() < out.len()
    {
        return Ok(opt.stdout);
    }

    Ok(out)
}

fn image_has_transparency(img: &DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    img.to_rgba8().pixels().any(|pixel| pixel[3] < 255)
}

fn flatten_onto_white(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = RgbImage::new(w, h);
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let alpha = u16::from(pixel[3]);
        let inv = 255 - alpha;
        let r = ((u16::from(pixel[0]) * alpha + 255 * inv) / 255) as u8;
        let g = ((u16::from(pixel[1]) * alpha + 255 * inv) / 255) as u8;
        let b = ((u16::from(pixel[2]) * alpha + 255 * inv) / 255) as u8;
        out.put_pixel(x, y, Rgb([r, g, b]));
    }
    out
}

fn scaled_dims(orig_w: u32, orig_h: u32, scale: f32) -> Option<(u32, u32)> {
    let w = (orig_w as f32 * scale).round() as u32;
    let h = (orig_h as f32 * scale).round() as u32;
    if w < MIN_SCALED_EDGE || h < MIN_SCALED_EDGE {
        return None;
    }
    Some((w, h))
}

fn record_candidate(
    best: &mut Option<EncodedCandidate>,
    candidate: EncodedCandidate,
    target_bytes: usize,
) -> Option<EncodedCandidate> {
    if candidate.bytes.len() <= target_bytes {
        return Some(candidate);
    }
    let is_smaller = best
        .as_ref()
        .is_none_or(|prev| candidate.bytes.len() < prev.bytes.len());
    if is_smaller {
        *best = Some(candidate);
    }
    None
}

fn finalize_candidate(
    candidate: EncodedCandidate,
    name: Option<&str>,
    original_mime: &str,
    original_bytes: usize,
) -> CompressedMedia {
    let compressed_bytes = candidate.bytes.len();
    let output_name = name.map(|n| {
        if candidate.mime_type.eq_ignore_ascii_case(original_mime) {
            n.to_owned()
        } else {
            replace_extension(n, candidate.extension)
        }
    });
    let summary = format_image_summary(
        candidate.width,
        candidate.height,
        original_bytes,
        compressed_bytes,
    );
    CompressedMedia {
        name: output_name,
        mime_type: candidate.mime_type.to_owned(),
        bytes: candidate.bytes,
        original_bytes,
        compressed_bytes,
        compressed: true,
        metadata: Some(MediaMetadata {
            summary,
            video: None,
            image: Some(ImageMetadata {
                width: candidate.width,
                height: candidate.height,
                format: candidate.format.to_owned(),
            }),
        }),
    }
}

fn format_from_mime(mime_type: &str) -> Option<ImageFormat> {
    match mime_type.to_ascii_lowercase().as_str() {
        "image/png" => Some(ImageFormat::Png),
        "image/jpeg" | "image/jpg" => Some(ImageFormat::Jpeg),
        "image/webp" => Some(ImageFormat::WebP),
        "image/gif" => Some(ImageFormat::Gif),
        "image/bmp" => Some(ImageFormat::Bmp),
        "image/tiff" => Some(ImageFormat::Tiff),
        _ => None,
    }
}

fn mime_from_image_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("tif" | "tiff") => "image/tiff",
        _ => "image/png",
    }
}
