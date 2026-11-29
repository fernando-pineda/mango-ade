use crate::family::PreviewKind;

const IMAGE_SIGNATURES: &[&[u8]] = &[
    b"\x89PNG\r\n\x1a\n",
    b"\xff\xd8\xff",
    b"GIF87a",
    b"GIF89a",
    b"II*\0",
    b"MM\0*",
    b"\0\0\x01\0",
];
const IMAGE_BRANDS: &[&[u8]] = &[b"avif", b"avis", b"heic", b"heix", b"mif1", b"msf1"];
const VIDEO_BRANDS: &[&[u8]] = &[
    b"isom", b"iso2", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"M4V ", b"qt  ",
    b"3gp4", b"3gp5", b"3g2a", b"dash",
];
const MATROSKA_SIGNATURE: &[u8] = b"\x1a\x45\xdf\xa3";
const BMP_DIB_HEADER_SIZES: &[u32] = &[12, 40, 52, 56, 64, 108, 124];

pub(crate) fn detect(bytes: &[u8]) -> PreviewKind {
    if is_image(bytes) {
        PreviewKind::Image
    } else if is_video(bytes) {
        PreviewKind::Video
    } else if is_text(bytes) {
        PreviewKind::Text
    } else {
        PreviewKind::Other
    }
}

fn is_image(bytes: &[u8]) -> bool {
    IMAGE_SIGNATURES
        .iter()
        .any(|signature| bytes.starts_with(signature))
        || riff_form(bytes) == Some(b"WEBP")
        || ftyp_brand(bytes).is_some_and(|brand| IMAGE_BRANDS.contains(&brand))
        || is_bmp(bytes)
}

fn is_video(bytes: &[u8]) -> bool {
    bytes.starts_with(MATROSKA_SIGNATURE)
        || riff_form(bytes) == Some(b"AVI ")
        || ftyp_brand(bytes).is_some_and(|brand| VIDEO_BRANDS.contains(&brand))
}

fn is_bmp(bytes: &[u8]) -> bool {
    let dib_header_size = bytes
        .get(14..18)
        .and_then(|size| <[u8; 4]>::try_from(size).ok())
        .map(u32::from_le_bytes);
    bytes.starts_with(b"BM")
        && bytes.get(6..10) == Some(&[0; 4][..])
        && dib_header_size.is_some_and(|size| BMP_DIB_HEADER_SIZES.contains(&size))
}

fn is_text(bytes: &[u8]) -> bool {
    !bytes.contains(&0)
        && match std::str::from_utf8(bytes) {
            Ok(_) => true,
            Err(error) => error.error_len().is_none(),
        }
}

fn riff_form(bytes: &[u8]) -> Option<&[u8]> {
    bytes
        .starts_with(b"RIFF")
        .then(|| bytes.get(8..12))
        .flatten()
}

fn ftyp_brand(bytes: &[u8]) -> Option<&[u8]> {
    (bytes.get(4..8)? == b"ftyp")
        .then(|| bytes.get(8..12))
        .flatten()
}
