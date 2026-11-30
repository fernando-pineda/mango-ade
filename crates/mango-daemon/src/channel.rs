use std::io;
use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use mango_protocol::{
    HandshakeError, RequestError, RequestHeader, channel, daemon_handshake, decode_header,
};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio_util::bytes::{Bytes, BytesMut};

use crate::caller::{Caller, Evidence};
use crate::daemon::DAEMON_VERSION;
use crate::service::{Services, reply_failure};

const OUTBOX_CAPACITY: usize = 256;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ChannelError {
    #[error(transparent)]
    Handshake(#[from] HandshakeError),
    #[error("malformed request header")]
    MalformedHeader,
    #[error(transparent)]
    Io(#[from] io::Error),
}

pub(crate) enum Peer {
    OwnerDevice,
    LocalProcess(Evidence),
}

pub(crate) async fn serve_channel<S>(
    stream: S,
    peer: Peer,
    services: Arc<Services>,
) -> Result<(), ChannelError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let mut channel = channel(stream);
    let hello = daemon_handshake(&mut channel, DAEMON_VERSION).await?;
    let caller = match peer {
        Peer::OwnerDevice => Ok(Caller::Owner),
        Peer::LocalProcess(evidence) => {
            let services = services.clone();
            tokio::task::spawn_blocking(move || {
                services.identify(evidence, hello.session_key.as_ref())
            })
            .await
            .unwrap_or_else(|error| Err(format!("identifying the caller failed: {error}")))
        }
    };
    let (mut sink, mut frames) = channel.split();
    let (outbox, mut queue) = mpsc::channel::<Bytes>(OUTBOX_CAPACITY);
    let writer = async move {
        while let Some(frame) = queue.recv().await {
            sink.send(frame).await?;
        }
        Ok::<(), ChannelError>(())
    };
    let reader = async move {
        while let Some(frame) = frames.next().await {
            dispatch(frame?, &services, &caller, &outbox).await?;
        }
        Ok::<(), ChannelError>(())
    };
    tokio::select! {
        result = reader => result,
        result = writer => result,
    }
}

async fn dispatch(
    mut frame: BytesMut,
    services: &Services,
    caller: &Result<Caller, String>,
    outbox: &mpsc::Sender<Bytes>,
) -> Result<(), ChannelError> {
    let (header, body) =
        decode_header::<RequestHeader>(&frame).map_err(|_| ChannelError::MalformedHeader)?;
    let caller = match caller {
        Ok(caller) => *caller,
        Err(reason) => {
            reply_failure(outbox, header.id, RequestError::Refused(reason.clone())).await;
            return Ok(());
        }
    };
    let body_start = frame.len() - body.len();
    let body = frame.split_off(body_start).freeze();
    match services.route(header.family, header.family_version) {
        Ok(route) => {
            tokio::spawn(route.call(header.id, caller, body, outbox.clone()));
        }
        Err(error) => reply_failure(outbox, header.id, error).await,
    }
    Ok(())
}
