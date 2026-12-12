use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde_json::Value;

const TOOL_MARKERS: &[&str] = &[
    "imagegen",
    "generateimage",
    "imagegeneration",
    "imagegenerator",
    "texttoimage",
];
const EXACT_TITLES: &[&str] = &[
    "imagegeneration",
    "generateimage",
    "imagegen",
    "generatingimage",
];
const RAW_KIND_KEYS: &[&str] = &[
    "TypeName",
    "typeName",
    "type_name",
    "subagent_type",
    "subagentType",
];
const PROMPT_KEYS: &[&str] = &["prompt", "Prompt", "description", "Description"];
const REVISED_PREFIX: &str = "Revised prompt:";
pub(crate) const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Image {
    pub mime_type: &'static str,
    pub extension: &'static str,
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl Image {
    pub(crate) fn sniff(data: Vec<u8>) -> Result<Self, String> {
        let (mime_type, extension, (width, height)) = if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            ("image/png", "png", png_size(&data))
        } else if data.starts_with(&[0xff, 0xd8, 0xff]) {
            ("image/jpeg", "jpg", jpeg_size(&data))
        } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
            ("image/gif", "gif", gif_size(&data))
        } else if data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
            ("image/webp", "webp", webp_size(&data))
        } else {
            return Err("the file is not a PNG, JPEG, WebP or GIF image".to_owned());
        };
        Ok(Self {
            mime_type,
            extension,
            width,
            height,
            data,
        })
    }

    pub(crate) fn digest(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        self.data.hash(&mut hasher);
        hasher.finish()
    }
}

fn be16(data: &[u8], at: usize) -> u32 {
    data.get(at..at + 2).map_or(0, |bytes| {
        u32::from(u16::from_be_bytes([bytes[0], bytes[1]]))
    })
}

fn le16(data: &[u8], at: usize) -> u32 {
    data.get(at..at + 2).map_or(0, |bytes| {
        u32::from(u16::from_le_bytes([bytes[0], bytes[1]]))
    })
}

fn le24(data: &[u8], at: usize) -> u32 {
    data.get(at..at + 3).map_or(0, |bytes| {
        u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0])
    })
}

fn png_size(data: &[u8]) -> (u32, u32) {
    let read = |at: usize| {
        data.get(at..at + 4).map_or(0, |bytes| {
            u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        })
    };
    (read(16), read(20))
}

fn gif_size(data: &[u8]) -> (u32, u32) {
    (le16(data, 6), le16(data, 8))
}

fn jpeg_size(data: &[u8]) -> (u32, u32) {
    let mut at = 2;
    while at + 9 < data.len() {
        if data[at] != 0xff {
            at += 1;
            continue;
        }
        let marker = data[at + 1];
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            return (be16(data, at + 7), be16(data, at + 5));
        }
        if marker == 0xff || matches!(marker, 0x01 | 0xd0..=0xd9) {
            at += if marker == 0xff { 1 } else { 2 };
            continue;
        }
        at += 2 + be16(data, at + 2) as usize;
    }
    (0, 0)
}

fn webp_size(data: &[u8]) -> (u32, u32) {
    match data.get(12..16) {
        Some(b"VP8X") => (le24(data, 24) + 1, le24(data, 27) + 1),
        Some(b"VP8L") => {
            let bits = data.get(21..25).map_or(0, |bytes| {
                u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
            });
            ((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        }
        Some(b"VP8 ") => (le16(data, 26) & 0x3fff, le16(data, 28) & 0x3fff),
        _ => (0, 0),
    }
}

pub(crate) fn read_image(path: &Path, cap: usize) -> Result<Image, String> {
    let shown = path.display();
    if !path.is_absolute() {
        return Err(format!("{shown} is not an absolute path"));
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .open(path)
        .map_err(|error| {
            if error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error()) {
                format!("{shown} is not a regular file")
            } else {
                format!("cannot read {shown}: {error}")
            }
        })?;
    let metadata = file
        .metadata()
        .map_err(|error| format!("cannot read {shown}: {error}"))?;
    if !metadata.is_file() {
        return Err(format!("{shown} is not a regular file"));
    }
    let mut data = Vec::new();
    file.take(cap as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|error| format!("cannot read {shown}: {error}"))?;
    if data.len() > cap {
        return Err(format!(
            "{shown} is larger than {} MiB",
            cap / (1024 * 1024)
        ));
    }
    Image::sniff(data)
}

fn normalized(text: &str) -> String {
    text.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|ch| ch.to_ascii_lowercase())
        .collect()
}

fn raw_input(update: &Value) -> Option<&serde_json::Map<String, Value>> {
    update
        .get("rawInput")
        .and_then(Value::as_object)
        .or_else(|| update.get("args").and_then(Value::as_object))
}

pub(crate) fn is_generation_tool(update: &Value) -> bool {
    let raw = raw_input(update);
    let named = [
        update["name"].as_str(),
        crate::acp::explicit_tool_name(update),
    ]
    .into_iter()
    .chain(
        RAW_KIND_KEYS
            .iter()
            .map(|key| raw.and_then(|raw| raw.get(*key)).and_then(Value::as_str)),
    )
    .flatten()
    .any(|field| {
        let field = normalized(field);
        TOOL_MARKERS.iter().any(|marker| field.contains(marker))
    });
    named
        || update["title"]
            .as_str()
            .is_some_and(|title| EXACT_TITLES.contains(&normalized(title).as_str()))
}

pub(crate) fn tool_label(update: &Value) -> String {
    let raw = raw_input(update);
    RAW_KIND_KEYS
        .iter()
        .find_map(|key| raw.and_then(|raw| raw.get(*key)).and_then(Value::as_str))
        .or_else(|| update["title"].as_str())
        .or_else(|| crate::acp::explicit_tool_name(update))
        .unwrap_or("image tool")
        .to_owned()
}

pub(crate) fn tool_prompt(update: &Value) -> Option<String> {
    let raw = raw_input(update)?;
    PROMPT_KEYS
        .iter()
        .find_map(|key| raw.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|prompt| !prompt.is_empty())
        .map(str::to_owned)
}

fn content_blocks(update: &Value) -> impl Iterator<Item = &Value> {
    update["content"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|item| match item.get("content") {
            Some(inner) if item["type"] == "content" => inner,
            _ => item,
        })
}

pub(crate) fn revised_prompt(update: &Value) -> Option<String> {
    content_blocks(update).find_map(|block| {
        block["text"]
            .as_str()
            .and_then(|text| text.trim().strip_prefix(REVISED_PREFIX))
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    })
}

pub(crate) fn tool_payloads(update: &Value) -> Vec<String> {
    content_blocks(update)
        .filter(|block| block["type"] == "image")
        .filter_map(|block| block["data"].as_str())
        .filter(|data| !data.is_empty())
        .map(str::to_owned)
        .collect()
}

pub(crate) fn decode_image(payload: &str, cap: usize) -> Result<Image, String> {
    let data = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|error| format!("the image is not valid base64: {error}"))?;
    if data.len() > cap {
        return Err(format!(
            "the image is larger than {} MiB",
            cap / (1024 * 1024)
        ));
    }
    Image::sniff(data)
}

pub(crate) fn tool_image_paths(update: &Value) -> Vec<PathBuf> {
    content_blocks(update)
        .filter(|block| block["type"] == "image")
        .filter_map(|block| block["uri"].as_str())
        .flat_map(image_paths)
        .collect()
}

fn local_path(token: &str) -> Option<PathBuf> {
    let token = token.trim_end_matches(['.', ',', ';', ':', '!', '?']);
    let path = match token.strip_prefix("file://") {
        Some(rest) => url::Url::parse(&format!("file://{rest}"))
            .ok()?
            .to_file_path()
            .ok()?,
        None if token.starts_with('/') => PathBuf::from(token),
        None => return None,
    };
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGE_EXTENSIONS
        .contains(&extension.as_str())
        .then_some(path)
}

pub(crate) fn image_paths(text: &str) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    for token in text.split(|ch: char| {
        ch.is_whitespace() || matches!(ch, '(' | ')' | '[' | ']' | '<' | '>' | '"' | '\'' | '`')
    }) {
        if let Some(path) = local_path(token)
            && !paths.contains(&path)
        {
            paths.push(path);
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const PNG_1X2: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAAW4yFwAAAADUlEQVR4nGP4zwAC/wEIAAH/2ZC7NQAAAABJRU5ErkJggg==";

    fn subagent_call(status: &str) -> Value {
        json!({
            "sessionUpdate": if status == "in_progress" { "tool_call" } else { "tool_call_update" },
            "toolCallId": "call_1",
            "name": "invoke_subagent",
            "args": { "Prompt": "A small red apple on white", "Role": "Image Generator", "TypeName": "image-generator" },
            "status": status,
            "kind": "other",
            "title": "Run invoke_subagent",
            "rawInput": { "Prompt": "A small red apple on white", "Role": "Image Generator", "TypeName": "image-generator" },
        })
    }

    #[test]
    fn subagent_image_generators_are_detected_with_their_prompt() {
        let call = subagent_call("in_progress");
        assert!(is_generation_tool(&call));
        assert_eq!(
            tool_prompt(&call).as_deref(),
            Some("A small red apple on white")
        );
        assert_eq!(tool_label(&call), "image-generator");
        assert!(tool_payloads(&subagent_call("completed")).is_empty());
    }

    #[test]
    fn titled_image_generation_carries_revised_prompt_and_base64_image() {
        let started = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "ig_1",
            "title": "Image generation",
            "kind": "other",
            "status": "in_progress",
            "rawInput": { "call_id": "ig_1" },
        });
        assert!(is_generation_tool(&started));
        assert_eq!(tool_prompt(&started), None);
        assert_eq!(tool_label(&started), "Image generation");
        let ended = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "ig_1",
            "status": "completed",
            "content": [
                { "type": "content", "content": { "type": "text", "text": "Revised prompt: a red apple, studio light" } },
                { "type": "content", "content": { "type": "image", "data": PNG_1X2, "mimeType": "image/png", "uri": "/tmp/demo/ig_1.png" } },
            ],
        });
        assert_eq!(
            revised_prompt(&ended).as_deref(),
            Some("a red apple, studio light")
        );
        let payloads = tool_payloads(&ended);
        assert_eq!(payloads.len(), 1);
        let image = decode_image(&payloads[0], 1024).unwrap();
        assert_eq!(
            (image.mime_type, image.width, image.height),
            ("image/png", 1, 2)
        );
        assert_eq!(
            tool_image_paths(&ended),
            vec![PathBuf::from("/tmp/demo/ig_1.png")]
        );
        assert!(
            decode_image(&payloads[0], 10)
                .unwrap_err()
                .contains("larger")
        );
        assert!(decode_image("%%%", 1024).is_err());
        assert!(
            decode_image("Zm9v", 1024)
                .unwrap_err()
                .contains("not a PNG")
        );
    }

    #[test]
    fn named_generate_image_tools_match_and_ordinary_tools_do_not() {
        for update in [
            json!({ "toolCallId": "t", "name": "generate_image" }),
            json!({ "toolCallId": "t", "title": "Run x", "_meta": { "tool_name": "mcp__demo__text_to_image" } }),
            json!({ "toolCallId": "t", "title": "ImageGen" }),
            json!({ "toolCallId": "t", "title": "Run invoke_subagent", "rawInput": { "subagent_type": "image-generator" } }),
        ] {
            assert!(is_generation_tool(&update), "{update}");
        }
        for update in [
            json!({ "toolCallId": "t", "title": "Search for image generation tips", "kind": "search" }),
            json!({ "toolCallId": "t", "title": "Read docs/image-generation.md", "rawInput": { "path": "/a.png" } }),
            json!({ "toolCallId": "t", "name": "run_command", "rawInput": { "CommandLine": "generate_image.sh" } }),
            json!({ "toolCallId": "t", "name": "view_image" }),
            json!({ "toolCallId": "t", "name": "invoke_subagent", "rawInput": { "Role": "Image Generator", "TypeName": "researcher" } }),
        ] {
            assert!(!is_generation_tool(&update), "{update}");
        }
    }

    #[test]
    fn sniffing_reads_the_size_of_every_supported_format() {
        let gif = [b"GIF89a".as_slice(), &[3, 0, 5, 0], &[0; 8]].concat();
        assert_eq!(
            Image::sniff(gif).map(|image| (image.extension, image.width, image.height)),
            Ok(("gif", 3, 5))
        );
        let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0];
        jpeg.extend([0xff, 0xc0, 0, 11, 8, 0, 7, 0, 9, 3, 0, 0]);
        assert_eq!(
            Image::sniff(jpeg).map(|image| (image.extension, image.width, image.height)),
            Ok(("jpg", 9, 7))
        );
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
        webp.extend([0; 8]);
        webp.extend([9, 0, 0, 4, 0, 0]);
        assert_eq!(
            Image::sniff(webp).map(|image| (image.extension, image.width, image.height)),
            Ok(("webp", 10, 5))
        );
        assert!(Image::sniff(b"#!/bin/sh".to_vec()).is_err());
    }

    #[test]
    fn reading_an_image_refuses_symlinks_relative_paths_and_oversized_files() {
        let dir = std::env::temp_dir().join(format!("mango-generation-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("a.png");
        std::fs::write(
            &real,
            base64::engine::general_purpose::STANDARD
                .decode(PNG_1X2)
                .unwrap(),
        )
        .unwrap();
        let link = dir.join("link.png");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(read_image(&real, 1024).map(|image| image.height), Ok(2));
        assert!(
            read_image(&link, 1024)
                .unwrap_err()
                .contains("not a regular file")
        );
        assert!(
            read_image(Path::new("a.png"), 1024)
                .unwrap_err()
                .contains("absolute")
        );
        assert!(read_image(&real, 8).unwrap_err().contains("larger"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn image_paths_come_from_file_urls_and_absolute_paths_in_prose() {
        let reply = "\n\n[/tmp/demo/cwd/red_apple.jpg](file:///tmp/demo/cwd/red_apple.jpg)\nAlso saved `/home/me/My%20Pics/a.PNG` and file:///tmp/with%20space/b.webp. Not ./c.png, file://remote/d.png or /etc/passwd.";
        assert_eq!(
            image_paths(reply),
            vec![
                PathBuf::from("/tmp/demo/cwd/red_apple.jpg"),
                PathBuf::from("/home/me/My%20Pics/a.PNG"),
                PathBuf::from("/tmp/with space/b.webp"),
            ]
        );
    }
}
