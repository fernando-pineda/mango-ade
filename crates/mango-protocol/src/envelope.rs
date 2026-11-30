use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio_util::bytes::Bytes;

use crate::family::FamilyId;
use crate::version::Side;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RequestId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequestHeader {
    pub id: RequestId,
    pub family: FamilyId,
    pub family_version: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReplyHeader {
    Response { id: RequestId },
    Event { id: RequestId },
    Failure { id: RequestId, error: RequestError },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum RequestError {
    #[error("the daemon does not serve family {0}")]
    UnsupportedFamily(FamilyId),
    #[error(transparent)]
    FamilyVersionMismatch(FamilyVersionMismatch),
    #[error("malformed request body")]
    Malformed,
    #[error("{0}")]
    Refused(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error(
    "family {family} mismatch: client speaks v{client}, daemon speaks v{daemon}; update the {}",
    self.side_to_update()
)]
pub struct FamilyVersionMismatch {
    pub family: FamilyId,
    pub client: u16,
    pub daemon: u16,
}

impl FamilyVersionMismatch {
    pub fn side_to_update(&self) -> Side {
        Side::to_update(self.client, self.daemon)
    }
}

pub fn encode<H: Serialize, B: Serialize>(header: &H, body: &B) -> Result<Bytes, postcard::Error> {
    let frame = postcard::to_allocvec(header)?;
    postcard::to_extend(body, frame).map(Bytes::from)
}

pub fn decode_header<H: DeserializeOwned>(frame: &[u8]) -> Result<(H, &[u8]), postcard::Error> {
    postcard::take_from_bytes(frame)
}
