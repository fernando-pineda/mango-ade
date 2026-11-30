use tokio::io::AsyncReadExt;
use tokio::process::ChildStdout;

use crate::family::{DisplayError, VideoFrame};

const SIGNATURE: &[u8] = b"FLV";
const FILE_HEADER_LENGTH: usize = 9;
const TAG_HEADER_LENGTH: usize = 11;
const TAG_TRAILER_LENGTH: usize = 4;
const VIDEO_TAG: u8 = 9;
const VIDEO_HEADER_LENGTH: usize = 5;
const KEY_FRAME: u8 = 1;
const AVC: u8 = 7;
const SEQUENCE_HEADER: u8 = 0;
const NAL_UNITS: u8 = 1;
const RECORD_HEADER_LENGTH: usize = 5;
const FOUR_BYTE_NAL_LENGTHS: u8 = 3;
const START_CODE: [u8; 4] = [0, 0, 0, 1];

pub struct FlvReader {
    reader: ChildStdout,
    parameter_sets: Option<Vec<u8>>,
}

impl FlvReader {
    pub async fn open(mut reader: ChildStdout) -> Result<Self, DisplayError> {
        let mut header = [0; FILE_HEADER_LENGTH + TAG_TRAILER_LENGTH];
        reader.read_exact(&mut header).await.map_err(read_failed)?;
        if !header.starts_with(SIGNATURE) {
            return Err(invalid("the encoder output is not FLV"));
        }
        Ok(Self {
            reader,
            parameter_sets: None,
        })
    }

    pub async fn next_frame(&mut self) -> Result<VideoFrame, DisplayError> {
        loop {
            let (kind, body) = self.next_tag().await?;
            if kind != VIDEO_TAG {
                continue;
            }
            if let Some(frame) = self.video_frame(&body)? {
                return Ok(frame);
            }
        }
    }

    async fn next_tag(&mut self) -> Result<(u8, Vec<u8>), DisplayError> {
        let mut header = [0; TAG_HEADER_LENGTH];
        self.reader
            .read_exact(&mut header)
            .await
            .map_err(read_failed)?;
        let length = u32::from_be_bytes([0, header[1], header[2], header[3]]);
        let length = usize::try_from(length).map_err(|error| invalid(&error.to_string()))?;
        let mut body = vec![0; length + TAG_TRAILER_LENGTH];
        self.reader
            .read_exact(&mut body)
            .await
            .map_err(read_failed)?;
        body.truncate(length);
        Ok((header[0], body))
    }

    fn video_frame(&mut self, body: &[u8]) -> Result<Option<VideoFrame>, DisplayError> {
        let (header, payload) = body
            .split_at_checked(VIDEO_HEADER_LENGTH)
            .ok_or_else(|| invalid("video tag shorter than its header"))?;
        if header[0] & 0x0f != AVC {
            return Err(invalid("video tag is not H.264"));
        }
        let key = header[0] >> 4 == KEY_FRAME;
        match header[1] {
            SEQUENCE_HEADER => {
                self.parameter_sets = Some(parameter_sets(payload)?);
                Ok(None)
            }
            NAL_UNITS => {
                let mut data = Vec::with_capacity(payload.len());
                if key {
                    let parameter_sets = self
                        .parameter_sets
                        .as_ref()
                        .ok_or_else(|| invalid("key frame before the sequence header"))?;
                    data.extend_from_slice(parameter_sets);
                }
                append_nal_units(payload, &mut data)?;
                Ok(Some(VideoFrame { key, data }))
            }
            _ => Ok(None),
        }
    }
}

fn parameter_sets(record: &[u8]) -> Result<Vec<u8>, DisplayError> {
    let mut rest = record;
    let header = take(&mut rest, RECORD_HEADER_LENGTH)?;
    if header[4] & 0x03 != FOUR_BYTE_NAL_LENGTHS {
        return Err(invalid("NAL lengths are not 4 bytes"));
    }
    let mut annex_b = Vec::new();
    let sps_count = take(&mut rest, 1)?[0] & 0x1f;
    append_parameter_sets(&mut rest, sps_count, &mut annex_b)?;
    let pps_count = take(&mut rest, 1)?[0];
    append_parameter_sets(&mut rest, pps_count, &mut annex_b)?;
    Ok(annex_b)
}

fn append_parameter_sets(
    rest: &mut &[u8],
    count: u8,
    annex_b: &mut Vec<u8>,
) -> Result<(), DisplayError> {
    for _ in 0..count {
        let length = take(rest, 2)?;
        let length = usize::from(u16::from_be_bytes([length[0], length[1]]));
        annex_b.extend_from_slice(&START_CODE);
        annex_b.extend_from_slice(take(rest, length)?);
    }
    Ok(())
}

fn append_nal_units(payload: &[u8], annex_b: &mut Vec<u8>) -> Result<(), DisplayError> {
    let mut rest = payload;
    while !rest.is_empty() {
        let length = take(&mut rest, 4)?;
        let length = u32::from_be_bytes([length[0], length[1], length[2], length[3]]);
        let length = usize::try_from(length).map_err(|error| invalid(&error.to_string()))?;
        annex_b.extend_from_slice(&START_CODE);
        annex_b.extend_from_slice(take(&mut rest, length)?);
    }
    Ok(())
}

fn take<'a>(rest: &mut &'a [u8], count: usize) -> Result<&'a [u8], DisplayError> {
    let (taken, remainder) = rest
        .split_at_checked(count)
        .ok_or_else(|| invalid("video tag ends inside a length-prefixed field"))?;
    *rest = remainder;
    Ok(taken)
}

fn invalid(reason: &str) -> DisplayError {
    DisplayError::Failed(format!("video encoder output: {reason}"))
}

fn read_failed(error: std::io::Error) -> DisplayError {
    DisplayError::Failed(format!("video encoder output: {error}"))
}
