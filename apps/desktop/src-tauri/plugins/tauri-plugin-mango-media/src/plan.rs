use serde::Deserialize;

pub const LONG_EDGES: [u32; 4] = [1280, 960, 720, 480];
pub const FRAME_RATES: [f64; 3] = [30.0, 24.0, 15.0];
pub const MAX_ATTEMPTS: usize = 4;

const SAFETY_MARGIN: f64 = 0.9;
const CONTAINER_OVERHEAD: f64 = 0.03;
const MIN_BITS_PER_PIXEL: f64 = 0.04;
const MIN_VIDEO_BITRATE: f64 = 150_000.0;
const MAX_VIDEO_BITRATE: f64 = 8_000_000.0;
const RETRY_FACTOR: f64 = 0.85;
const MIN_DURATION_SECS: f64 = 0.5;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
    pub fps: f64,
    pub has_audio: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Attempt {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_bitrate: u32,
    pub audio_bitrate: u32,
    step: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Fits(VideoInfo),
    StillTooLarge { smallest_bytes: u64 },
    TooLong { max_duration_secs: f64 },
}

pub fn target_bytes(max_bytes: u64) -> f64 {
    max_bytes as f64 * SAFETY_MARGIN
}

pub fn audio_bitrate(has_audio: bool, total_bps: f64) -> u32 {
    match (has_audio, total_bps) {
        (false, _) => 0,
        (true, bps) if bps >= 1_000_000.0 => 96_000,
        (true, bps) if bps >= 400_000.0 => 64_000,
        (true, _) => 32_000,
    }
}

pub fn video_bitrate(source: &VideoInfo, max_bytes: u64) -> f64 {
    available_video_bitrate(source, max_bytes).clamp(MIN_VIDEO_BITRATE, MAX_VIDEO_BITRATE)
}

pub fn max_duration_secs(source: &VideoInfo, max_bytes: u64) -> f64 {
    let floor_bps = (MIN_VIDEO_BITRATE + f64::from(audio_bitrate(source.has_audio, 0.0)))
        / (1.0 - CONTAINER_OVERHEAD);
    target_bytes(max_bytes) * 8.0 / floor_bps
}

fn available_video_bitrate(source: &VideoInfo, max_bytes: u64) -> f64 {
    let total_bps = target_bytes(max_bytes) * 8.0 / duration(source);
    total_bps * (1.0 - CONTAINER_OVERHEAD) - f64::from(audio_bitrate(source.has_audio, total_bps))
}

pub fn ladder(source: &VideoInfo) -> Vec<(u32, f64)> {
    let top_edge = source.width.max(source.height).min(LONG_EDGES[0]);
    let mut edges = vec![top_edge];
    edges.extend(LONG_EDGES.into_iter().filter(|&edge| edge < top_edge));
    let top_fps = if source.fps.is_finite() && source.fps > 0.0 {
        source.fps.min(FRAME_RATES[0])
    } else {
        FRAME_RATES[0]
    };
    let mut rates = vec![top_fps];
    rates.extend(FRAME_RATES.into_iter().filter(|&fps| fps < top_fps));
    edges
        .into_iter()
        .flat_map(|edge| rates.iter().map(move |&fps| (edge, fps)))
        .collect()
}

pub fn scaled_size(width: u32, height: u32, long_edge: u32) -> (u32, u32) {
    let scale = (f64::from(long_edge) / f64::from(width.max(height).max(1))).min(1.0);
    let even = |value: u32| -> u32 {
        let scaled = (f64::from(value) * scale).round() as u32;
        (scaled - scaled % 2).max(2)
    };
    (even(width), even(height))
}

pub fn first_attempt(source: &VideoInfo, max_bytes: u64) -> Attempt {
    choose(source, max_bytes, video_bitrate(source, max_bytes), 0)
}

pub fn next_attempt(
    source: &VideoInfo,
    max_bytes: u64,
    previous: &Attempt,
    produced_bytes: u64,
) -> Option<Attempt> {
    if f64::from(previous.video_bitrate) <= MIN_VIDEO_BITRATE {
        return None;
    }
    let ratio = target_bytes(max_bytes) / produced_bytes.max(1) as f64;
    let bitrate = (f64::from(previous.video_bitrate) * ratio * RETRY_FACTOR)
        .clamp(MIN_VIDEO_BITRATE, MAX_VIDEO_BITRATE);
    Some(choose(source, max_bytes, bitrate, previous.step))
}

pub fn compress<E>(
    source: &VideoInfo,
    max_bytes: u64,
    mut encode: impl FnMut(&Attempt) -> Result<VideoInfo, E>,
) -> Result<Outcome, E> {
    if available_video_bitrate(source, max_bytes) < MIN_VIDEO_BITRATE {
        return Ok(Outcome::TooLong {
            max_duration_secs: max_duration_secs(source, max_bytes),
        });
    }
    let mut attempt = Some(first_attempt(source, max_bytes));
    let mut smallest = u64::MAX;
    for _ in 0..MAX_ATTEMPTS {
        let Some(current) = attempt else { break };
        let encoded = encode(&current)?;
        if encoded.size_bytes <= max_bytes {
            return Ok(Outcome::Fits(encoded));
        }
        smallest = smallest.min(encoded.size_bytes);
        attempt = next_attempt(source, max_bytes, &current, encoded.size_bytes);
    }
    Ok(Outcome::StillTooLarge {
        smallest_bytes: smallest,
    })
}

fn duration(source: &VideoInfo) -> f64 {
    if source.duration_secs.is_finite() {
        source.duration_secs.max(MIN_DURATION_SECS)
    } else {
        MIN_DURATION_SECS
    }
}

fn choose(source: &VideoInfo, max_bytes: u64, video_bitrate: f64, from_step: usize) -> Attempt {
    let steps = ladder(source);
    let last = steps.len() - 1;
    let total_bps = target_bytes(max_bytes) * 8.0 / duration(source);
    let audio_bitrate = audio_bitrate(source.has_audio, total_bps);
    let build = |step: usize| {
        let (edge, fps) = steps[step];
        let (width, height) = scaled_size(source.width, source.height, edge);
        Attempt {
            width,
            height,
            fps,
            video_bitrate: video_bitrate as u32,
            audio_bitrate,
            step,
        }
    };
    (from_step.min(last)..=last)
        .map(build)
        .find(|attempt| bits_per_pixel(attempt) >= MIN_BITS_PER_PIXEL)
        .unwrap_or_else(|| build(last))
}

fn bits_per_pixel(attempt: &Attempt) -> f64 {
    f64::from(attempt.video_bitrate)
        / (f64::from(attempt.width) * f64::from(attempt.height) * attempt.fps)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    fn screen_recording(duration_secs: f64) -> VideoInfo {
        VideoInfo {
            duration_secs,
            width: 1178,
            height: 2556,
            codec: "hevc".to_owned(),
            fps: 60.0,
            has_audio: true,
            size_bytes: 180 * MIB,
        }
    }

    #[test]
    fn ladder_starts_at_1280_and_caps_frame_rate_at_30() {
        let steps = ladder(&screen_recording(30.0));
        assert_eq!(steps[0], (1280, 30.0));
        assert_eq!(steps[1], (1280, 24.0));
        assert_eq!(steps[2], (1280, 15.0));
        assert_eq!(steps[3], (960, 30.0));
        assert_eq!(steps.last(), Some(&(480, 15.0)));
        assert_eq!(steps.len(), 12);
    }

    #[test]
    fn ladder_never_upscales_small_or_slow_sources() {
        let small = VideoInfo {
            width: 640,
            height: 360,
            fps: 20.0,
            ..screen_recording(10.0)
        };
        assert_eq!(
            ladder(&small),
            vec![(640, 20.0), (640, 15.0), (480, 20.0), (480, 15.0)]
        );
    }

    #[test]
    fn scaled_size_keeps_portrait_orientation_and_even_dimensions() {
        assert_eq!(scaled_size(1178, 2556, 1280), (590, 1280));
        assert_eq!(scaled_size(2556, 1178, 960), (960, 442));
        assert_eq!(scaled_size(641, 361, 1280), (640, 360));
    }

    #[test]
    fn short_clip_keeps_1280_at_30_fps() {
        let attempt = first_attempt(&screen_recording(20.0), 12 * MIB);
        assert_eq!(
            (attempt.width, attempt.height, attempt.fps),
            (590, 1280, 30.0)
        );
        assert_eq!(attempt.audio_bitrate, 96_000);
        assert!(attempt.video_bitrate > 3_000_000);
    }

    #[test]
    fn longer_clip_drops_frame_rate_before_resolution() {
        let attempt = first_attempt(&screen_recording(150.0), 12 * MIB);
        assert_eq!(attempt.width.max(attempt.height), 1280);
        assert!(attempt.fps < 30.0);
    }

    #[test]
    fn very_long_clip_steps_down_resolution() {
        let attempt = first_attempt(&screen_recording(300.0), 12 * MIB);
        assert!(attempt.width.max(attempt.height) < 1280);
        assert_eq!(attempt.audio_bitrate, 32_000);
    }

    #[test]
    fn bitrate_budget_leaves_room_for_audio_and_container() {
        let source = screen_recording(60.0);
        let total_bits = video_bitrate(&source, 12 * MIB) * 60.0 + 64_000.0 * 60.0;
        assert!(total_bits / 8.0 < (12 * MIB) as f64 * SAFETY_MARGIN);
    }

    fn encoded(size_bytes: u64) -> VideoInfo {
        VideoInfo {
            codec: "h264".to_owned(),
            size_bytes,
            ..screen_recording(60.0)
        }
    }

    #[test]
    fn compress_retries_with_tighter_attempts_until_it_fits() {
        let source = screen_recording(60.0);
        let mut attempts = Vec::new();
        let outcome = compress::<()>(&source, 12 * MIB, |attempt| {
            attempts.push(*attempt);
            Ok(encoded(if attempts.len() < 3 {
                15 * MIB
            } else {
                11 * MIB
            }))
        });
        assert_eq!(outcome, Ok(Outcome::Fits(encoded(11 * MIB))));
        assert_eq!(attempts.len(), 3);
        assert!(attempts[1].video_bitrate < attempts[0].video_bitrate);
        assert!(attempts[2].video_bitrate < attempts[1].video_bitrate);
        assert!(attempts.windows(2).all(|pair| pair[1].step >= pair[0].step));
    }

    #[test]
    fn compress_reports_the_smallest_result_when_nothing_fits() {
        let mut sizes = [20 * MIB, 14 * MIB, 16 * MIB, 13 * MIB].into_iter();
        let outcome = compress::<()>(&screen_recording(60.0), 12 * MIB, |_| {
            Ok(encoded(sizes.next().unwrap_or(u64::MAX)))
        });
        assert_eq!(
            outcome,
            Ok(Outcome::StillTooLarge {
                smallest_bytes: 13 * MIB
            })
        );
    }

    #[test]
    fn clips_too_long_for_the_bitrate_floor_are_refused_without_encoding() {
        let source = screen_recording(1800.0);
        let outcome = compress::<()>(&source, 12 * MIB, |_| panic!("must not encode"));
        let Ok(Outcome::TooLong { max_duration_secs }) = outcome else {
            panic!("expected TooLong, got {outcome:?}");
        };
        assert!((400.0..600.0).contains(&max_duration_secs));
        assert!(
            available_video_bitrate(&screen_recording(max_duration_secs - 1.0), 12 * MIB)
                >= MIN_VIDEO_BITRATE
        );
    }

    #[test]
    fn retries_stop_once_the_bitrate_floor_is_reached() {
        let source = screen_recording(470.0);
        let mut attempts = Vec::new();
        let outcome = compress::<()>(&source, 12 * MIB, |attempt| {
            attempts.push(*attempt);
            Ok(encoded(20 * MIB))
        });
        assert_eq!(
            outcome,
            Ok(Outcome::StillTooLarge {
                smallest_bytes: 20 * MIB
            })
        );
        assert!(attempts.len() < MAX_ATTEMPTS);
        assert_eq!(
            attempts.last().map(|attempt| attempt.video_bitrate),
            Some(150_000)
        );
    }

    #[test]
    fn silent_sources_spend_no_bits_on_audio() {
        let silent = VideoInfo {
            has_audio: false,
            ..screen_recording(60.0)
        };
        assert_eq!(first_attempt(&silent, 12 * MIB).audio_bitrate, 0);
        assert!(
            video_bitrate(&silent, 12 * MIB) > video_bitrate(&screen_recording(60.0), 12 * MIB)
        );
    }

    #[test]
    fn unknown_duration_and_frame_rate_fall_back_to_safe_values() {
        let odd = VideoInfo {
            duration_secs: f64::NAN,
            fps: 0.0,
            ..screen_recording(60.0)
        };
        let attempt = first_attempt(&odd, 12 * MIB);
        assert_eq!(attempt.fps, 30.0);
        assert!(attempt.video_bitrate > 0);
        assert_eq!(ladder(&odd)[0], (1280, 30.0));
    }

    #[test]
    fn tiny_sources_keep_even_dimensions() {
        let tiny = VideoInfo {
            width: 3,
            height: 1,
            ..screen_recording(5.0)
        };
        assert_eq!(ladder(&tiny), vec![(3, 30.0), (3, 24.0), (3, 15.0)]);
        assert_eq!(scaled_size(3, 1, 3), (2, 2));
    }

    #[test]
    fn compress_stops_on_encoder_errors() {
        let outcome = compress(&screen_recording(60.0), 12 * MIB, |_| Err("encoder failed"));
        assert_eq!(outcome, Err("encoder failed"));
    }

    #[test]
    fn video_info_reads_the_swift_payload() {
        let info: VideoInfo = serde_json::from_str(
            r#"{"durationSecs":12.5,"width":590,"height":1280,"codec":"h264","fps":30,"hasAudio":true,"sizeBytes":9000000}"#,
        )
        .expect("payload parses");
        assert_eq!(info.width, 590);
        assert_eq!(info.codec, "h264");
        assert!(info.has_audio);
    }
}
