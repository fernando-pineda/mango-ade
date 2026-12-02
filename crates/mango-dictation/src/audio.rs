use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::DictationError;

pub const TARGET_SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

pub type LevelCallback = Arc<dyn Fn(f32) + Send + Sync>;

pub fn downmix_to_mono(samples: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return samples.to_vec();
    }
    let frame_count = samples.len() / channels;
    let mut mono = Vec::with_capacity(frame_count);
    let inv = 1.0 / channels as f32;
    for frame in samples.chunks_exact(channels) {
        let sum: f32 = frame.iter().copied().sum();
        mono.push(sum * inv);
    }
    mono
}

pub fn resample_linear(samples: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if samples.is_empty() || from_rate == 0 || to_rate == 0 {
        return Vec::new();
    }
    if from_rate == to_rate {
        return samples.to_vec();
    }
    let ratio = f64::from(from_rate) / f64::from(to_rate);
    let out_len = ((samples.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    let last_idx = samples.len() - 1;
    for i in 0..out_len {
        let src_pos = (i as f64) * ratio;
        let idx = (src_pos.floor() as usize).min(last_idx);
        let next = (idx + 1).min(last_idx);
        let frac = (src_pos - idx as f64) as f32;
        let value = samples[idx] * (1.0 - frac) + samples[next] * frac;
        out.push(value);
    }
    out
}

pub fn compute_rms_level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let v = f64::from(s);
            v * v
        })
        .sum();
    let rms = (sum_sq / samples.len() as f64).sqrt() as f32;
    if rms <= 0.002 {
        return 0.0;
    }
    ((rms * 4.5).powf(0.65)).clamp(0.0, 1.0)
}

pub fn encode_wav_pcm16(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);
    let byte_rate = sample_rate.saturating_mul(2);

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for &sample in samples {
        let clamped = sample.clamp(-1.0, 1.0);
        let scaled = (clamped * f32::from(i16::MAX)).round() as i16;
        out.extend_from_slice(&scaled.to_le_bytes());
    }
    out
}

pub fn list_input_devices() -> Vec<InputDeviceInfo> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        native::list_input_devices()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Vec::new()
    }
}

pub struct AudioCapture {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    inner: native::NativeCapture,
}

impl AudioCapture {
    pub fn start(device_id: Option<&str>, on_level: LevelCallback) -> Result<Self, DictationError> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            Ok(Self {
                inner: native::NativeCapture::start(device_id, on_level)?,
            })
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (device_id, on_level);
            Err(DictationError::Audio(
                "Microphone capture requires macOS or Windows desktop runtime".to_owned(),
            ))
        }
    }

    pub fn stop(self) -> Vec<f32> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.inner.stop()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Vec::new()
        }
    }

    pub fn cancel(self) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.inner.cancel();
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod native {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{FromSample, SampleFormat};

    use super::{
        InputDeviceInfo, LevelCallback, TARGET_SAMPLE_RATE, compute_rms_level, downmix_to_mono,
        resample_linear,
    };
    use crate::DictationError;

    pub(super) fn list_input_devices() -> Vec<InputDeviceInfo> {
        let host = cpal::default_host();
        let default_id = host
            .default_input_device()
            .and_then(|d| d.id().ok())
            .map(|id| id.to_string());
        let Ok(devices) = host.input_devices() else {
            return Vec::new();
        };
        devices
            .filter_map(|device| {
                let id = device.id().ok()?.to_string();
                let name = device
                    .description()
                    .map(|desc| desc.name().to_owned())
                    .unwrap_or_else(|_| device.to_string());
                let is_default = default_id.as_deref() == Some(id.as_str());
                Some(InputDeviceInfo {
                    id,
                    name,
                    is_default,
                })
            })
            .collect()
    }

    struct CaptureBuffer {
        mono_raw: Vec<f32>,
        smoothed_level: f32,
        last_level_emit: Instant,
    }

    pub(super) struct NativeCapture {
        _stream: cpal::Stream,
        buffer: Arc<Mutex<CaptureBuffer>>,
        input_sample_rate: u32,
    }

    impl NativeCapture {
        pub(super) fn start(
            device_id: Option<&str>,
            on_level: LevelCallback,
        ) -> Result<Self, DictationError> {
            let host = cpal::default_host();
            let device = match device_id {
                Some(id_str) if !id_str.trim().is_empty() => {
                    let parsed = id_str.parse().map_err(|_| {
                        DictationError::Audio(format!("Invalid input device id: {id_str}"))
                    })?;
                    host.device_by_id(&parsed)
                        .or_else(|| host.default_input_device())
                }
                _ => host.default_input_device(),
            }
            .ok_or_else(|| DictationError::Audio("No input microphone available".to_owned()))?;

            let config = device
                .default_input_config()
                .map_err(|e| DictationError::Audio(format!("Failed to read input config: {e}")))?;

            let channels = usize::from(config.channels());
            let input_sample_rate = config.sample_rate();
            let sample_format = config.sample_format();
            let buffer = Arc::new(Mutex::new(CaptureBuffer {
                mono_raw: Vec::with_capacity(input_sample_rate as usize * 8),
                smoothed_level: 0.0,
                last_level_emit: Instant::now() - Duration::from_millis(50),
            }));

            let err_fn = |err| {
                eprintln!("dictation audio stream error: {err}");
            };

            let stream = match sample_format {
                SampleFormat::F32 => {
                    let buf = buffer.clone();
                    let cb = on_level.clone();
                    device.build_input_stream(
                        config.into(),
                        move |data: &[f32], _| push_samples(data, channels, &buf, &cb),
                        err_fn,
                        None,
                    )
                }
                SampleFormat::I16 => {
                    let buf = buffer.clone();
                    let cb = on_level.clone();
                    device.build_input_stream(
                        config.into(),
                        move |data: &[i16], _| {
                            let converted: Vec<f32> =
                                data.iter().map(|&s| f32::from_sample(s)).collect();
                            push_samples(&converted, channels, &buf, &cb);
                        },
                        err_fn,
                        None,
                    )
                }
                SampleFormat::I32 => {
                    let buf = buffer.clone();
                    let cb = on_level.clone();
                    device.build_input_stream(
                        config.into(),
                        move |data: &[i32], _| {
                            let converted: Vec<f32> =
                                data.iter().map(|&s| f32::from_sample(s)).collect();
                            push_samples(&converted, channels, &buf, &cb);
                        },
                        err_fn,
                        None,
                    )
                }
                other => {
                    return Err(DictationError::Audio(format!(
                        "Unsupported microphone sample format: {other}"
                    )));
                }
            }
            .map_err(|e| DictationError::Audio(format!("Failed to start audio stream: {e}")))?;

            stream
                .play()
                .map_err(|e| DictationError::Audio(format!("Failed to play audio stream: {e}")))?;

            Ok(Self {
                _stream: stream,
                buffer,
                input_sample_rate,
            })
        }

        pub(super) fn stop(self) -> Vec<f32> {
            drop(self._stream);
            let raw = self
                .buffer
                .lock()
                .map(|mut guard| std::mem::take(&mut guard.mono_raw))
                .unwrap_or_default();
            resample_linear(&raw, self.input_sample_rate, TARGET_SAMPLE_RATE)
        }

        pub(super) fn cancel(self) {
            drop(self._stream);
        }
    }

    fn push_samples(
        interleaved: &[f32],
        channels: usize,
        buffer: &Arc<Mutex<CaptureBuffer>>,
        on_level: &LevelCallback,
    ) {
        let mono = downmix_to_mono(interleaved, channels);
        let chunk_level = compute_rms_level(&mono);
        let emit_level = if let Ok(mut guard) = buffer.lock() {
            guard.mono_raw.extend_from_slice(&mono);
            guard.smoothed_level = guard.smoothed_level * 0.55 + chunk_level * 0.45;
            if guard.last_level_emit.elapsed() >= Duration::from_millis(40) {
                guard.last_level_emit = Instant::now();
                Some(guard.smoothed_level)
            } else {
                None
            }
        } else {
            None
        };
        if let Some(level) = emit_level {
            on_level(level);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmixes_stereo_to_mono() {
        let stereo = vec![1.0, 0.0, -0.5, 0.5, 0.25, 0.75];
        assert_eq!(downmix_to_mono(&stereo, 2), vec![0.5, 0.0, 0.5]);
    }

    #[test]
    fn resamples_48khz_and_44100hz_to_16khz() {
        let sine_48k: Vec<f32> = (0..48_000)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 48_000.0).sin())
            .collect();
        let resampled = resample_linear(&sine_48k, 48_000, TARGET_SAMPLE_RATE);
        assert_eq!(resampled.len(), 16_000);

        let sine_44k: Vec<f32> = (0..44_100)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 44_100.0).sin())
            .collect();
        let resampled_44 = resample_linear(&sine_44k, 44_100, TARGET_SAMPLE_RATE);
        assert_eq!(resampled_44.len(), 16_000);
    }

    #[test]
    fn rms_level_scales_from_silence_to_full_scale() {
        assert_eq!(compute_rms_level(&[0.0; 160]), 0.0);
        let speech = compute_rms_level(&[0.08; 160]);
        assert!(speech > 0.2 && speech < 0.85, "speech={speech}");
        assert!((compute_rms_level(&[1.0; 160]) - 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn encodes_valid_pcm16_wav() {
        let samples = vec![0.0, 0.5, -0.5, 1.0, -1.0];
        let wav = encode_wav_pcm16(&samples, TARGET_SAMPLE_RATE);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        let data_size = u32::from_le_bytes(wav[40..44].try_into().unwrap());
        assert_eq!(data_size, (samples.len() * 2) as u32);
        assert_eq!(wav.len(), 44 + samples.len() * 2);
    }
}
