use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ExtendedColorType, ImageFormat, RgbImage};

use crate::frame::Frame;

pub const WHOLE_BLOCKS: u32 = 600;
pub const CLOSE_BLOCKS: u32 = 200;
pub const CLOSE_GROW: f64 = 1.6;
pub const CLOSE_SHARE: f64 = 0.3;
const BLOCK: u32 = 32;
const MIN_BLOCKS: u32 = 64;
const QUALITY: u8 = 92;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Region {
    pub fn around(x: f64, y: f64) -> Self {
        let edge = |center: f64| (center - CLOSE_SHARE / 2.0).clamp(0.0, 1.0 - CLOSE_SHARE);
        Self {
            x: edge(x),
            y: edge(y),
            w: CLOSE_SHARE,
            h: CLOSE_SHARE,
        }
    }

    pub fn outward(&self, x: f64, y: f64) -> (f64, f64) {
        (self.x + x * self.w, self.y + y * self.h)
    }
}

pub fn fit(width: f64, height: f64, blocks: u32, grow: f64) -> (u32, u32) {
    let scale = grow.min((f64::from(blocks) * f64::from(BLOCK * BLOCK) / (width * height)).sqrt());
    let side = |length: f64| ((length * scale / f64::from(BLOCK)).round() as u32).max(2);
    let (mut across, mut down) = (side(width), side(height));
    while across * down > blocks {
        if f64::from(across) / f64::from(down) > width / height {
            across -= 1;
        } else {
            down -= 1;
        }
    }
    while across * down < MIN_BLOCKS {
        across += 1;
        down += 1;
    }
    (across * BLOCK, down * BLOCK)
}

fn encode(image: &RgbImage) -> Result<Vec<u8>, image::ImageError> {
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, QUALITY).encode(
        image.as_raw(),
        image.width(),
        image.height(),
        ExtendedColorType::Rgb8,
    )?;
    Ok(jpeg)
}

pub struct Screenshot(RgbImage);

impl Screenshot {
    pub fn decode(frame: &Frame) -> Result<Self, image::ImageError> {
        image::load_from_memory_with_format(&frame.jpeg, ImageFormat::Jpeg)
            .map(|decoded| Self(decoded.to_rgb8()))
    }

    pub fn whole(&self) -> Result<Vec<u8>, image::ImageError> {
        let (width, height) = fit(
            f64::from(self.0.width()),
            f64::from(self.0.height()),
            WHOLE_BLOCKS,
            1.0,
        );
        encode(&image::imageops::resize(
            &self.0,
            width,
            height,
            FilterType::Lanczos3,
        ))
    }

    pub fn close_up(&self, region: Region) -> Result<Vec<u8>, image::ImageError> {
        let (full_width, full_height) = (f64::from(self.0.width()), f64::from(self.0.height()));
        let crop_width = ((region.w * full_width) as u32).max(1);
        let crop_height = ((region.h * full_height) as u32).max(1);
        let cropped = image::imageops::crop_imm(
            &self.0,
            (region.x * full_width) as u32,
            (region.y * full_height) as u32,
            crop_width,
            crop_height,
        )
        .to_image();
        let (width, height) = fit(
            f64::from(crop_width),
            f64::from(crop_height),
            CLOSE_BLOCKS,
            CLOSE_GROW,
        );
        encode(&image::imageops::resize(
            &cropped,
            width,
            height,
            FilterType::Lanczos3,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_are_sized_in_whole_blocks_within_the_budget() {
        let (width, height) = fit(1512.0, 982.0, WHOLE_BLOCKS, 1.0);
        assert_eq!((width % 32, height % 32), (0, 0));
        assert!(width / 32 * (height / 32) <= WHOLE_BLOCKS);
        assert!(width <= 1512 && height <= 982);
        let (width, height) = fit(100.0, 100.0, CLOSE_BLOCKS, CLOSE_GROW);
        assert!(width / 32 * (height / 32) >= 64);
    }

    #[test]
    fn close_ups_stay_on_screen_and_map_back() {
        let corner = Region::around(0.02, 0.99);
        assert!((corner.x - 0.0).abs() < f64::EPSILON);
        assert!((corner.y - 0.7).abs() < 1e-9);
        let middle = Region::around(0.5, 0.5);
        let (x, y) = middle.outward(0.5, 0.5);
        assert!((x - 0.5).abs() < 1e-9 && (y - 0.5).abs() < 1e-9);
    }

    #[test]
    fn frames_decode_and_shrink_to_jpeg() {
        let frame = Frame::solid(1, 1280, 720, [40, 80, 120]);
        let shot = Screenshot::decode(&frame).unwrap();
        let whole = Frame::from_jpeg(2, shot.whole().unwrap()).unwrap();
        assert_eq!((whole.width % 32, whole.height % 32), (0, 0));
        let close = Frame::from_jpeg(3, shot.close_up(Region::around(0.5, 0.5)).unwrap()).unwrap();
        assert_eq!((close.width % 32, close.height % 32), (0, 0));
    }
}
