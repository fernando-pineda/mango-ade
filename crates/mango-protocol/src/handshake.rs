use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_util::bytes::{Bytes, BytesMut};

use crate::family::session::SessionKey;
use crate::framing::Channel;
use crate::version::{PROTOCOL_VERSION, Side};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    pub client_version: String,
    pub session_key: Option<SessionKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Welcome {
    pub daemon_version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error(
    "protocol mismatch: client speaks v{client}, daemon speaks v{daemon}; update the {}",
    self.side_to_update()
)]
pub struct VersionMismatch {
    pub client: u16,
    pub daemon: u16,
}

impl VersionMismatch {
    pub fn side_to_update(&self) -> Side {
        Side::to_update(self.client, self.daemon)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum HandshakeError {
    #[error(transparent)]
    VersionMismatch(#[from] VersionMismatch),
    #[error("channel closed during the handshake")]
    Closed,
    #[error("malformed handshake frame")]
    Malformed,
    #[error("handshake encoding failed: {0}")]
    Encode(postcard::Error),
    #[error("handshake transport failed: {0}")]
    Io(#[from] std::io::Error),
}

pub async fn client_handshake<S>(
    channel: &mut Channel<S>,
    client_version: &str,
    session_key: Option<SessionKey>,
) -> Result<Welcome, HandshakeError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let hello = Hello {
        client_version: client_version.to_owned(),
        session_key,
    };
    channel.send(versioned(&hello)?).await?;
    let frame = next_frame(channel).await?;
    let (daemon, body) = split_version(&frame)?;
    if daemon != PROTOCOL_VERSION {
        return Err(VersionMismatch {
            client: PROTOCOL_VERSION,
            daemon,
        }
        .into());
    }
    postcard::from_bytes(body).map_err(|_| HandshakeError::Malformed)
}

pub async fn daemon_handshake<S>(
    channel: &mut Channel<S>,
    daemon_version: &str,
) -> Result<Hello, HandshakeError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let frame = next_frame(channel).await?;
    let (client, body) = split_version(&frame)?;
    if client != PROTOCOL_VERSION {
        let version_only = Bytes::copy_from_slice(&PROTOCOL_VERSION.to_be_bytes());
        channel.send(version_only).await?;
        return Err(VersionMismatch {
            client,
            daemon: PROTOCOL_VERSION,
        }
        .into());
    }
    let hello = decode_hello(body)?;
    let welcome = Welcome {
        daemon_version: daemon_version.to_owned(),
    };
    channel.send(versioned(&welcome)?).await?;
    Ok(hello)
}

fn decode_hello(body: &[u8]) -> Result<Hello, HandshakeError> {
    let (client_version, key) =
        postcard::take_from_bytes(body).map_err(|_| HandshakeError::Malformed)?;
    let session_key = match key {
        [] => None,
        key => postcard::from_bytes(key).map_err(|_| HandshakeError::Malformed)?,
    };
    Ok(Hello {
        client_version,
        session_key,
    })
}

fn versioned<T: Serialize>(body: &T) -> Result<Bytes, HandshakeError> {
    let prefix = PROTOCOL_VERSION.to_be_bytes().to_vec();
    postcard::to_extend(body, prefix)
        .map(Bytes::from)
        .map_err(HandshakeError::Encode)
}

fn split_version(frame: &[u8]) -> Result<(u16, &[u8]), HandshakeError> {
    let (prefix, body) = frame
        .split_first_chunk::<2>()
        .ok_or(HandshakeError::Malformed)?;
    Ok((u16::from_be_bytes(*prefix), body))
}

async fn next_frame<S>(channel: &mut Channel<S>) -> Result<BytesMut, HandshakeError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    Ok(channel.next().await.ok_or(HandshakeError::Closed)??)
}
