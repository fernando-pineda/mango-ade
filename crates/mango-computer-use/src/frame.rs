use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageFormat};

pub const THUMB_SIDE: usize = 64;
const TILES: usize = 16;
const TILE_DELTA: u8 = 6;

#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("frame image: {0}")]
    Image(#[from] image::ImageError),
    #[error("frame buffer is {got} bytes, expected {expected}")]
    Size { got: usize, expected: usize },
}

#[derive(Clone, PartialEq, Eq)]
pub struct Frame {
    pub seq: u64,
    pub width: u32,
    pub height: u32,
    pub jpeg: Arc<[u8]>,
    pub luma: Arc<[u8]>,
    pub tiles: Option<TileHash>,
}

impl std::fmt::Debug for Frame {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Frame")
            .field("seq", &self.seq)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("jpeg_bytes", &self.jpeg.len())
            .finish()
    }
}

impl Frame {
    pub fn from_rgb(seq: u64, width: u32, height: u32, rgb: &[u8]) -> Result<Self, FrameError> {
        let expected = width as usize * height as usize * 3;
        if rgb.len() != expected {
            return Err(FrameError::Size {
                got: rgb.len(),
                expected,
            });
        }
        let mut jpeg = Vec::with_capacity(expected / 12);
        JpegEncoder::new_with_quality(&mut jpeg, 75).encode(
            rgb,
            width,
            height,
            ExtendedColorType::Rgb8,
        )?;
        Ok(Self {
            seq,
            width,
            height,
            jpeg: jpeg.into(),
            luma: thumbnail(width as usize, height as usize, rgb).into(),
            tiles: None,
        })
    }

    pub fn from_jpeg(seq: u64, jpeg: Vec<u8>) -> Result<Self, FrameError> {
        let decoded = image::load_from_memory_with_format(&jpeg, ImageFormat::Jpeg)?.to_rgb8();
        let (width, height) = decoded.dimensions();
        Ok(Self {
            seq,
            width,
            height,
            luma: thumbnail(width as usize, height as usize, decoded.as_raw()).into(),
            jpeg: jpeg.into(),
            tiles: None,
        })
    }

    pub fn solid(seq: u64, width: u32, height: u32, rgb: [u8; 3]) -> Self {
        let pixels: Vec<u8> = rgb
            .iter()
            .copied()
            .cycle()
            .take(width as usize * height as usize * 3)
            .collect();
        Self::from_rgb(seq, width, height, &pixels).unwrap_or_else(|_| Self {
            seq,
            width,
            height,
            jpeg: Arc::from(Vec::new()),
            luma: Arc::from(vec![0; THUMB_SIDE * THUMB_SIDE]),
            tiles: None,
        })
    }

    pub fn hash(&self) -> TileHash {
        self.tiles.unwrap_or_else(|| TileHash::of(&self.luma))
    }

    #[must_use]
    pub fn with_tiles(mut self, tiles: TileHash) -> Self {
        self.tiles = Some(tiles);
        self
    }

    pub fn crop_tiles(
        &self,
        (x0, y0, x1, y1): (usize, usize, usize, usize),
    ) -> Result<Self, FrameError> {
        let decoded = image::load_from_memory_with_format(&self.jpeg, ImageFormat::Jpeg)?.to_rgb8();
        let (width, height) = (self.width as usize, self.height as usize);
        let pad = 1;
        let left = x0.saturating_sub(pad) * width / TILES;
        let top = y0.saturating_sub(pad) * height / TILES;
        let right = ((x1 + 1 + pad).min(TILES)) * width / TILES;
        let bottom = ((y1 + 1 + pad).min(TILES)) * height / TILES;
        let crop = image::imageops::crop_imm(
            &decoded,
            u32::try_from(left).unwrap_or(0),
            u32::try_from(top).unwrap_or(0),
            u32::try_from(right - left).unwrap_or(1).max(1),
            u32::try_from(bottom - top).unwrap_or(1).max(1),
        )
        .to_image();
        Self::from_rgb(self.seq, crop.width(), crop.height(), crop.as_raw())
    }
}

fn thumbnail(width: usize, height: usize, rgb: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; THUMB_SIDE * THUMB_SIDE];
    if width == 0 || height == 0 {
        return out;
    }
    for (index, cell) in out.iter_mut().enumerate() {
        let (tx, ty) = (index % THUMB_SIDE, index / THUMB_SIDE);
        let (x0, x1) = (
            tx * width / THUMB_SIDE,
            ((tx + 1) * width / THUMB_SIDE).max(tx * width / THUMB_SIDE + 1),
        );
        let (y0, y1) = (
            ty * height / THUMB_SIDE,
            ((ty + 1) * height / THUMB_SIDE).max(ty * height / THUMB_SIDE + 1),
        );
        let mut sum = 0u64;
        let mut count = 0u64;
        for y in (y0..y1.min(height)).step_by(((y1 - y0) / 4).max(1)) {
            for x in (x0..x1.min(width)).step_by(((x1 - x0) / 4).max(1)) {
                let offset = (y * width + x) * 3;
                let (r, g, b) = (
                    u64::from(rgb[offset]),
                    u64::from(rgb[offset + 1]),
                    u64::from(rgb[offset + 2]),
                );
                sum += (r * 299 + g * 587 + b * 114) / 1000;
                count += 1;
            }
        }
        *cell = u8::try_from(sum / count.max(1)).unwrap_or(u8::MAX);
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileHash([u8; TILES * TILES]);

impl TileHash {
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        bytes.try_into().ok().map(Self)
    }

    pub fn dirty_tiles(&self, other: &Self) -> Option<(usize, usize, usize, usize)> {
        let mut bounds: Option<(usize, usize, usize, usize)> = None;
        for (index, (a, b)) in self.0.iter().zip(other.0.iter()).enumerate() {
            if a.abs_diff(*b) <= TILE_DELTA {
                continue;
            }
            let (x, y) = (index % TILES, index / TILES);
            bounds = Some(match bounds {
                None => (x, y, x, y),
                Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
            });
        }
        bounds
    }

    pub fn of(luma: &[u8]) -> Self {
        let mut tiles = [0u8; TILES * TILES];
        let span = THUMB_SIDE / TILES;
        for (index, tile) in tiles.iter_mut().enumerate() {
            let (tx, ty) = (index % TILES, index / TILES);
            let mut sum = 0u32;
            for y in ty * span..(ty + 1) * span {
                for x in tx * span..(tx + 1) * span {
                    sum += u32::from(luma.get(y * THUMB_SIDE + x).copied().unwrap_or(0));
                }
            }
            *tile = u8::try_from(sum / (span * span) as u32).unwrap_or(u8::MAX);
        }
        Self(tiles)
    }

    pub fn changed_tiles(&self, other: &Self) -> usize {
        self.0
            .iter()
            .zip(other.0.iter())
            .filter(|(a, b)| a.abs_diff(**b) > TILE_DELTA)
            .count()
    }

    pub fn differs(&self, other: &Self) -> bool {
        self.changed_tiles(other) > 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Settle {
    Waiting,
    Settled { changed: bool },
}

#[derive(Debug, Clone, Copy)]
pub struct SettleDetector {
    baseline: TileHash,
    last: TileHash,
    changed: bool,
    quiet_for: Duration,
    elapsed: Duration,
    stable_since: Duration,
    quiet: Duration,
    no_change: Duration,
    timeout: Duration,
}

impl SettleDetector {
    pub fn new(
        baseline: TileHash,
        quiet: Duration,
        no_change: Duration,
        timeout: Duration,
    ) -> Self {
        Self {
            baseline,
            last: baseline,
            changed: false,
            quiet_for: Duration::ZERO,
            elapsed: Duration::ZERO,
            stable_since: Duration::ZERO,
            quiet,
            no_change,
            timeout,
        }
    }

    pub fn feed(&mut self, hash: TileHash, elapsed: Duration) -> Settle {
        self.elapsed = elapsed;
        if hash.differs(&self.last) {
            self.last = hash;
            self.stable_since = elapsed;
        }
        if hash.differs(&self.baseline) {
            self.changed = true;
        }
        self.quiet_for = elapsed.saturating_sub(self.stable_since);
        if self.changed && self.quiet_for >= self.quiet {
            return Settle::Settled { changed: true };
        }
        if !self.changed && elapsed >= self.no_change {
            return Settle::Settled { changed: false };
        }
        if elapsed >= self.timeout {
            return Settle::Settled {
                changed: self.changed,
            };
        }
        Settle::Waiting
    }
}

#[derive(Debug)]
pub struct FrameRing {
    frames: VecDeque<Frame>,
    capacity: usize,
}

impl FrameRing {
    pub fn new(capacity: usize) -> Self {
        Self {
            frames: VecDeque::with_capacity(capacity.max(1)),
            capacity: capacity.max(1),
        }
    }

    pub fn push(&mut self, frame: Frame) {
        if self.frames.len() == self.capacity {
            self.frames.pop_front();
        }
        self.frames.push_back(frame);
    }

    pub fn latest(&self) -> Option<&Frame> {
        self.frames.back()
    }

    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }

    pub fn bytes(&self) -> usize {
        self.frames.iter().map(|frame| frame.jpeg.len()).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(value: u64) -> Duration {
        Duration::from_millis(value)
    }

    fn with_box(seq: u64, x: u32) -> Frame {
        let (width, height) = (320u32, 180u32);
        let mut rgb = vec![240u8; (width * height * 3) as usize];
        for y in 40..120 {
            for dx in 0..60 {
                let offset = ((y * width + x + dx) * 3) as usize;
                rgb[offset..offset + 3].copy_from_slice(&[20, 90, 200]);
            }
        }
        Frame::from_rgb(seq, width, height, &rgb).unwrap()
    }

    #[test]
    fn jpeg_round_trip_keeps_the_same_tile_hash() {
        let frame = with_box(1, 40);
        assert_eq!(&frame.jpeg[..2], &[0xFF, 0xD8]);
        let decoded = Frame::from_jpeg(2, frame.jpeg.to_vec()).unwrap();
        assert_eq!((decoded.width, decoded.height), (320, 180));
        assert!(!frame.hash().differs(&decoded.hash()));
    }

    #[test]
    fn tile_hash_detects_a_moved_element() {
        let before = with_box(1, 40).hash();
        let after = with_box(2, 200).hash();
        assert!(before.changed_tiles(&after) >= 8);
        assert!(!before.differs(&with_box(3, 40).hash()));
    }

    #[test]
    fn settles_soon_after_the_screen_stops_changing() {
        let base = with_box(0, 40).hash();
        let mid = with_box(1, 120).hash();
        let end = with_box(2, 200).hash();
        let mut detector = SettleDetector::new(base, ms(120), ms(400), ms(1500));
        assert_eq!(detector.feed(base, ms(30)), Settle::Waiting);
        assert_eq!(detector.feed(mid, ms(60)), Settle::Waiting);
        assert_eq!(detector.feed(end, ms(90)), Settle::Waiting);
        assert_eq!(detector.feed(end, ms(150)), Settle::Waiting);
        assert_eq!(
            detector.feed(end, ms(210)),
            Settle::Settled { changed: true }
        );
    }

    #[test]
    fn unchanged_screen_settles_after_the_no_change_window_and_flicker_hits_timeout() {
        let base = with_box(0, 40).hash();
        let mut detector = SettleDetector::new(base, ms(120), ms(400), ms(1500));
        assert_eq!(detector.feed(base, ms(399)), Settle::Waiting);
        assert_eq!(
            detector.feed(base, ms(400)),
            Settle::Settled { changed: false }
        );
        let flick = [with_box(1, 100).hash(), with_box(2, 160).hash()];
        let mut detector = SettleDetector::new(base, ms(120), ms(400), ms(1500));
        let mut outcome = Settle::Waiting;
        for step in 1..=30u64 {
            outcome = detector.feed(flick[(step % 2) as usize], ms(step * 50));
            if outcome != Settle::Waiting {
                assert_eq!(step * 50, 1500);
                break;
            }
        }
        assert_eq!(outcome, Settle::Settled { changed: true });
    }

    #[test]
    fn dirty_region_crops_only_the_changed_area() {
        let before = with_box(1, 40);
        let after = with_box(2, 200);
        let dirty = before.hash().dirty_tiles(&after.hash()).unwrap();
        assert!(dirty.0 <= 2 && dirty.2 >= 12, "{dirty:?}");
        let crop = after.crop_tiles(dirty).unwrap();
        assert!(crop.width < 320 && crop.height < 180);
        assert!(before.hash().dirty_tiles(&with_box(3, 40).hash()).is_none());
        let bytes = [7u8; 256];
        assert!(TileHash::from_bytes(&bytes).is_some());
        assert!(TileHash::from_bytes(&bytes[..10]).is_none());
    }

    #[test]
    fn ring_is_bounded_in_memory() {
        let mut ring = FrameRing::new(3);
        for seq in 0..10 {
            ring.push(Frame::solid(seq, 64, 36, [1, 2, 3]));
        }
        assert_eq!(ring.len(), 3);
        assert_eq!(ring.latest().map(|frame| frame.seq), Some(9));
        assert!(ring.bytes() > 0);
    }
}
