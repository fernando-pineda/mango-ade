use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::imageops::FilterType;
use mango_protocol::bots::ImageFormat;

use crate::family::DisplayError;

pub const MAX_EDGE: u32 = 1568;
const JPEG_QUALITY: u8 = 70;

#[derive(Debug, Clone, PartialEq)]
pub struct Shot {
    pub format: ImageFormat,
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

pub fn scale(width: u32, height: u32) -> f64 {
    f64::from(width.max(height)).max(f64::from(MAX_EDGE)) / f64::from(MAX_EDGE)
}

pub fn encode(png: &[u8], format: ImageFormat) -> Result<Shot, DisplayError> {
    let image =
        image::load_from_memory_with_format(png, image::ImageFormat::Png).map_err(failed)?;
    let (width, height) = (image.width(), image.height());
    if width.max(height) <= MAX_EDGE && format == ImageFormat::Png {
        return Ok(Shot {
            format,
            data: png.to_vec(),
            width,
            height,
            scale: 1.0,
        });
    }
    let image = if width.max(height) > MAX_EDGE {
        image.resize(MAX_EDGE, MAX_EDGE, FilterType::Triangle)
    } else {
        image
    };
    let mut data = Vec::new();
    match format {
        ImageFormat::Jpeg => JpegEncoder::new_with_quality(&mut data, JPEG_QUALITY)
            .encode_image(&image.to_rgb8())
            .map_err(failed)?,
        ImageFormat::Png => image
            .write_to(&mut Cursor::new(&mut data), image::ImageFormat::Png)
            .map_err(failed)?,
        ImageFormat::Webp => image
            .to_rgb8()
            .write_with_encoder(WebPEncoder::new_lossless(&mut data))
            .map_err(failed)?,
    }
    Ok(Shot {
        format,
        data,
        scale: scale(width, height),
        width: image.width(),
        height: image.height(),
    })
}

fn failed(error: image::ImageError) -> DisplayError {
    DisplayError::Failed(format!("screenshot not encoded: {error}"))
}

#[cfg(test)]
mod tests {
    use image::{Rgb, RgbImage};

    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut seed = 7u32;
        let image = RgbImage::from_fn(width, height, |_, _| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let [red, green, blue, _] = seed.to_be_bytes();
            Rgb([red, green, blue])
        });
        let mut data = Vec::new();
        image
            .write_to(&mut Cursor::new(&mut data), image::ImageFormat::Png)
            .unwrap();
        data
    }

    #[test]
    fn small_screens_become_jpeg_at_full_size() {
        let source = png(320, 200);
        let shot = encode(&source, ImageFormat::Jpeg).unwrap();
        assert_eq!(&shot.data[..3], &[0xFF, 0xD8, 0xFF]);
        assert_eq!((shot.width, shot.height, shot.scale), (320, 200, 1.0));
        assert!(
            shot.data.len() < source.len(),
            "{} >= {}",
            shot.data.len(),
            source.len()
        );
    }

    #[test]
    fn png_stays_lossless_and_untouched_when_small() {
        let source = png(64, 40);
        let shot = encode(&source, ImageFormat::Png).unwrap();
        assert_eq!(shot.data, source);
        assert_eq!(shot.scale, 1.0);
    }

    #[test]
    fn webp_is_lossless_and_smaller_than_png_on_flat_pixels() {
        let flat = RgbImage::from_fn(400, 300, |x, y| {
            if (x / 40 + y / 30) % 2 == 0 {
                Rgb([250, 250, 250])
            } else {
                Rgb([30, 90, 200])
            }
        });
        let mut source = Vec::new();
        flat.write_to(&mut Cursor::new(&mut source), image::ImageFormat::Png)
            .unwrap();
        let shot = encode(&source, ImageFormat::Webp).unwrap();
        assert_eq!(
            (&shot.data[..4], &shot.data[8..12]),
            (&b"RIFF"[..], &b"WEBP"[..])
        );
        assert_eq!((shot.width, shot.height, shot.scale), (400, 300, 1.0));
        let decoded = image::load_from_memory_with_format(&shot.data, image::ImageFormat::WebP)
            .unwrap()
            .to_rgb8();
        assert_eq!(decoded, flat);
        assert!(
            shot.data.len() < source.len(),
            "{} >= {}",
            shot.data.len(),
            source.len()
        );
    }

    #[test]
    fn large_screens_shrink_to_the_long_edge_and_report_the_scale() {
        let shot = encode(&png(MAX_EDGE * 2, 40), ImageFormat::Png).unwrap();
        assert_eq!(&shot.data[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!((shot.width, shot.height), (MAX_EDGE, 20));
        assert!((shot.scale - 2.0).abs() < 1e-9);
    }
}
