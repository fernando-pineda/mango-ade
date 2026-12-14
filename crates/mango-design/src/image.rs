pub const MAX_ASSET_BYTES: usize = 12 * 1024 * 1024;
const MAX_SIDE: u32 = 16_384;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Image {
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
    ])))
}

fn le16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
    ])))
}

fn le24(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
        *bytes.get(at + 2)?,
        0,
    ]))
}

fn png(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    let header = bytes.get(16..24)?;
    Some((
        u32::from_be_bytes([header[0], header[1], header[2], header[3]]),
        u32::from_be_bytes([header[4], header[5], header[6], header[7]]),
    ))
}

fn webp(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        b"VP8X" => Some((1 + le24(bytes, 24)?, 1 + le24(bytes, 27)?)),
        b"VP8L" if *bytes.get(20)? == 0x2f => {
            let bits = u32::from_le_bytes(bytes.get(21..25)?.try_into().ok()?);
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        b"VP8 " => Some((le16(bytes, 26)? & 0x3fff, le16(bytes, 28)? & 0x3fff)),
        _ => None,
    }
}

fn jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    while at + 4 <= bytes.len() {
        while bytes.get(at).is_some_and(|byte| *byte != 0xff) {
            at += 1;
        }
        while bytes.get(at) == Some(&0xff) {
            at += 1;
        }
        let marker = *bytes.get(at)?;
        at += 1;
        if marker == 0xd9 || marker == 0xda {
            return None;
        }
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        let length = usize::try_from(be16(bytes, at)?).ok()?;
        if length < 2 || at + length > bytes.len() {
            return None;
        }
        let frame = matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf);
        if frame {
            return Some((be16(bytes, at + 5)?, be16(bytes, at + 3)?));
        }
        at += length;
    }
    None
}

pub fn inspect(bytes: &[u8]) -> Option<Image> {
    let (mime, size) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("image/png", png(bytes))
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        ("image/webp", webp(bytes))
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        ("image/jpeg", jpeg(bytes))
    } else {
        return None;
    };
    let (width, height) = size?;
    ((1..=MAX_SIDE).contains(&width) && (1..=MAX_SIDE).contains(&height)).then_some(Image {
        mime,
        width,
        height,
    })
}

pub fn sha256(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn is_asset_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn png_of(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes
    }

    #[test]
    fn reads_png_dimensions() {
        assert_eq!(
            inspect(&png_of(390, 844)),
            Some(Image {
                mime: "image/png",
                width: 390,
                height: 844
            })
        );
    }

    #[test]
    fn reads_jpeg_dimensions_after_app_segments() {
        let mut bytes = vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46];
        bytes.extend_from_slice(&[0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x84, 0x05, 0xa0, 0x03]);
        bytes.extend_from_slice(&[0; 12]);
        assert_eq!(
            inspect(&bytes),
            Some(Image {
                mime: "image/jpeg",
                width: 1440,
                height: 900
            })
        );
    }

    #[test]
    fn reads_every_webp_flavour() {
        let mut extended = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
        extended.extend_from_slice(&[0; 8]);
        extended.extend_from_slice(&[0x85, 0x01, 0x00, 0x4b, 0x03, 0x00]);
        assert_eq!(
            inspect(&extended).map(|i| (i.width, i.height)),
            Some((390, 844))
        );
        let mut lossless = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        let bits: u32 = (1439) | (899 << 14);
        lossless.extend_from_slice(&bits.to_le_bytes());
        assert_eq!(
            inspect(&lossless).map(|i| (i.width, i.height)),
            Some((1440, 900))
        );
        let mut lossy = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
        lossy.extend_from_slice(&[0; 10]);
        lossy.extend_from_slice(&200u16.to_le_bytes());
        lossy.extend_from_slice(&400u16.to_le_bytes());
        assert_eq!(
            inspect(&lossy).map(|i| (i.width, i.height)),
            Some((200, 400))
        );
    }

    #[test]
    fn rejects_everything_else() {
        assert_eq!(inspect(b"GIF89a.........."), None);
        assert_eq!(
            inspect(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            None
        );
        assert_eq!(inspect(b"\x89PNG\r\n\x1a\n"), None);
        assert_eq!(inspect(&png_of(0, 10)), None);
        assert_eq!(inspect(&png_of(16_385, 10)), None);
        let mut chunk = png_of(390, 844);
        chunk[12..16].copy_from_slice(b"tEXt");
        assert_eq!(inspect(&chunk), None);
    }

    #[test]
    fn asset_ids_are_lowercase_sha256_hex_only() {
        let id = sha256(b"x");
        assert!(is_asset_id(&id));
        assert!(!is_asset_id("../../etc/passwd"));
        assert!(!is_asset_id(&id.to_uppercase()));
        assert!(!is_asset_id(&id[1..]));
    }
}
