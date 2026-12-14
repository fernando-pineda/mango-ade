use std::path::Path;

use crate::tools::{run_command, stderr_excerpt};
use crate::{CompressedMedia, MediaError, replace_extension};

const AVCONVERT: &str = "/usr/bin/avconvert";

const PRESETS: [&str; 6] = [
    "PresetHEVC1920x1080",
    "Preset1920x1080",
    "Preset1280x720",
    "Preset960x540",
    "Preset640x480",
    "PresetLowQuality",
];

fn avconvert_args<'a>(input: &'a str, output: &'a str, preset: &'a str) -> [&'a str; 7] {
    [
        "--source",
        input,
        "--output",
        output,
        "--preset",
        preset,
        "--replace",
    ]
}

#[cfg(target_os = "macos")]
pub(crate) fn compress_with_avconvert(
    input_path: &Path,
    name: Option<&str>,
    original_bytes: usize,
    max_bytes: usize,
    work_dir: &Path,
) -> Result<CompressedMedia, MediaError> {
    compress_with(
        Path::new(AVCONVERT),
        input_path,
        name,
        original_bytes,
        max_bytes,
        work_dir,
    )
}

fn compress_with(
    avconvert: &Path,
    input_path: &Path,
    name: Option<&str>,
    original_bytes: usize,
    max_bytes: usize,
    work_dir: &Path,
) -> Result<CompressedMedia, MediaError> {
    if !avconvert.is_file() {
        return Err(MediaError::ToolNotFound { tool: "ffmpeg" });
    }
    let input = input_path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 input path".to_owned()))?;
    let output_path = work_dir.join("native.mp4");
    let output = output_path
        .to_str()
        .ok_or_else(|| MediaError::InvalidMedia("non-UTF-8 output path".to_owned()))?;
    let mut smallest: Option<usize> = None;
    let mut failure = None;
    for preset in PRESETS {
        let run = run_command(
            avconvert,
            "avconvert",
            &avconvert_args(input, output, preset),
            None,
        )?;
        if !run.status.success() {
            failure = Some(stderr_excerpt(&run.stderr));
            continue;
        }
        let bytes = std::fs::read(&output_path)?;
        if bytes.len() <= max_bytes {
            return Ok(CompressedMedia {
                name: name.map(|name| replace_extension(name, "mp4")),
                mime_type: "video/mp4".to_owned(),
                original_bytes,
                compressed_bytes: bytes.len(),
                compressed: true,
                metadata: None,
                bytes,
            });
        }
        smallest = Some(smallest.map_or(bytes.len(), |best| best.min(bytes.len())));
    }
    match smallest {
        Some(compressed_bytes) => Err(MediaError::StillTooLarge {
            original_bytes,
            compressed_bytes,
            max_bytes,
        }),
        None => Err(MediaError::CommandFailed {
            tool: "avconvert",
            detail: failure.unwrap_or_else(|| "no export preset succeeded".to_owned()),
        }),
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    use super::{AVCONVERT, PRESETS, avconvert_args, compress_with};
    use crate::MediaError;

    fn fake_avconvert(dir: &Path, script: &str) -> PathBuf {
        let path = dir.join("avconvert");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn the_first_preset_that_fits_wins_after_failed_and_oversized_exports() {
        let dir = tempfile::TempDir::new().unwrap();
        let tool = fake_avconvert(
            dir.path(),
            r#"case "$6" in
  PresetHEVC1920x1080) echo "HEVC unavailable" >&2; exit 1 ;;
  Preset960x540) printf 0123456789 > "$4" ;;
  *) head -c 100 /dev/zero > "$4" ;;
esac"#,
        );
        let input = dir.path().join("in.mov");
        std::fs::write(&input, b"mov").unwrap();
        let fitted = compress_with(
            &tool,
            &input,
            Some("Screen Recording.mov"),
            300,
            50,
            dir.path(),
        )
        .unwrap();
        assert_eq!(fitted.bytes, b"0123456789");
        assert_eq!(fitted.name.as_deref(), Some("Screen Recording.mp4"));
        assert_eq!(fitted.mime_type, "video/mp4");
        assert_eq!((fitted.original_bytes, fitted.compressed_bytes), (300, 10));
        assert!(fitted.compressed);

        match compress_with(&tool, &input, None, 300, 5, dir.path()) {
            Err(MediaError::StillTooLarge {
                original_bytes: 300,
                compressed_bytes: 10,
                max_bytes: 5,
            }) => {}
            other => panic!("expected StillTooLarge, got {other:?}"),
        }

        let broken = fake_avconvert(dir.path(), "echo 'cannot open source' >&2; exit 1");
        match compress_with(&broken, &input, None, 300, 50, dir.path()) {
            Err(MediaError::CommandFailed {
                tool: "avconvert",
                detail,
            }) => {
                assert_eq!(detail, "cannot open source");
            }
            other => panic!("expected CommandFailed, got {other:?}"),
        }
        match compress_with(
            &dir.path().join("missing"),
            &input,
            None,
            300,
            50,
            dir.path(),
        ) {
            Err(MediaError::ToolNotFound { tool: "ffmpeg" }) => {}
            other => panic!("expected ToolNotFound, got {other:?}"),
        }
    }

    #[test]
    fn presets_step_down_from_full_hd_hevc_to_the_smallest_export() {
        assert_eq!(PRESETS.first(), Some(&"PresetHEVC1920x1080"));
        assert_eq!(PRESETS.last(), Some(&"PresetLowQuality"));
        let heights = PRESETS[1..5]
            .iter()
            .map(|preset| {
                preset
                    .rsplit_once('x')
                    .and_then(|(_, height)| height.parse::<u32>().ok())
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert!(
            heights.windows(2).all(|pair| pair[0] > pair[1]),
            "{heights:?}"
        );
        assert_eq!(AVCONVERT, "/usr/bin/avconvert");
    }

    #[test]
    fn avconvert_overwrites_the_output_for_each_preset() {
        assert_eq!(
            avconvert_args("/tmp/in.mov", "/tmp/out.mp4", "Preset1280x720"),
            [
                "--source",
                "/tmp/in.mov",
                "--output",
                "/tmp/out.mp4",
                "--preset",
                "Preset1280x720",
                "--replace",
            ]
        );
    }
}
