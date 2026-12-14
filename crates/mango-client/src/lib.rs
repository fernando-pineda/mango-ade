pub mod apps;

use std::io;
use std::marker::PhantomData;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use futures_util::{SinkExt, StreamExt};
use mango_protocol::session::SessionKey;
use mango_protocol::{
    Channel, Family, HandshakeError, ReplyHeader, RequestError, RequestHeader, RequestId, Welcome,
    channel, client_handshake, decode_header, encode,
};
use mango_transport::{
    HostCredentialPaths, IdentitySource, QuicConnection, QuicError, connect_quic,
};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::UnixStream;

const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, thiserror::Error)]
pub enum ClientError {
    #[error("daemon not reachable at {path}: {source}")]
    Unreachable { path: PathBuf, source: io::Error },
    #[error(transparent)]
    Quic(#[from] QuicError),
    #[error(transparent)]
    Handshake(#[from] HandshakeError),
    #[error(transparent)]
    Failure(#[from] RequestError),
    #[error("transport failed: {0}")]
    Io(#[from] io::Error),
    #[error("message encoding or decoding failed: {0}")]
    Codec(#[from] postcard::Error),
    #[error("the daemon closed the channel")]
    Closed,
    #[error("unexpected frame from the daemon")]
    UnexpectedFrame,
}

trait Stream: AsyncRead + AsyncWrite + Send {}

impl<S: AsyncRead + AsyncWrite + Send> Stream for S {}

pub struct Client {
    channel: Channel<Pin<Box<dyn Stream>>>,
    welcome: Welcome,
    next_id: u64,
    _connection: Option<QuicConnection>,
}

impl Client {
    pub async fn connect_unix(path: &Path) -> Result<Self, ClientError> {
        Self::connect_unix_as(path, None).await
    }

    pub async fn connect_unix_as(
        path: &Path,
        session_key: Option<SessionKey>,
    ) -> Result<Self, ClientError> {
        let stream =
            UnixStream::connect(path)
                .await
                .map_err(|source| ClientError::Unreachable {
                    path: path.to_owned(),
                    source,
                })?;
        Self::handshake(Box::pin(stream), None, session_key).await
    }

    pub async fn connect_quic<I: IdentitySource>(
        identity: &I,
        address: SocketAddr,
        credential: &HostCredentialPaths,
    ) -> Result<Self, ClientError> {
        let connection = connect_quic(identity, address, credential).await?;
        Self::from_quic(connection).await
    }

    pub async fn from_quic(connection: QuicConnection) -> Result<Self, ClientError> {
        let stream = connection.open_channel().await?;
        Self::handshake(Box::pin(stream), Some(connection), None).await
    }

    async fn handshake(
        stream: Pin<Box<dyn Stream>>,
        connection: Option<QuicConnection>,
        session_key: Option<SessionKey>,
    ) -> Result<Self, ClientError> {
        let mut channel = channel(stream);
        let welcome = client_handshake(&mut channel, CLIENT_VERSION, session_key).await?;
        Ok(Self {
            channel,
            welcome,
            next_id: 0,
            _connection: connection,
        })
    }

    pub fn welcome(&self) -> &Welcome {
        &self.welcome
    }

    pub async fn request<F: Family>(
        &mut self,
        request: F::Request,
    ) -> Result<F::Response, ClientError> {
        let id = self.send::<F>(&request).await?;
        self.response::<F>(id).await
    }

    pub async fn request_stream<F: Family>(
        &mut self,
        request: F::Request,
    ) -> Result<(F::Response, Events<'_, F>), ClientError> {
        let id = self.send::<F>(&request).await?;
        let response = self.response::<F>(id).await?;
        let events = Events {
            client: self,
            id,
            family: PhantomData,
        };
        Ok((response, events))
    }

    async fn send<F: Family>(&mut self, request: &F::Request) -> Result<RequestId, ClientError> {
        self.next_id += 1;
        let header = RequestHeader {
            id: RequestId(self.next_id),
            family: F::ID,
            family_version: F::VERSION,
        };
        self.channel.send(encode(&header, request)?).await?;
        Ok(header.id)
    }

    async fn response<F: Family>(&mut self, id: RequestId) -> Result<F::Response, ClientError> {
        let frame = self.channel.next().await.ok_or(ClientError::Closed)??;
        match decode_header::<ReplyHeader>(&frame)? {
            (ReplyHeader::Response { id: replied }, body) if replied == id => {
                Ok(postcard::from_bytes(body)?)
            }
            (ReplyHeader::Failure { id: replied, error }, _) if replied == id => Err(error.into()),
            _ => Err(ClientError::UnexpectedFrame),
        }
    }
}

pub struct Events<'a, F> {
    client: &'a mut Client,
    id: RequestId,
    family: PhantomData<fn() -> F>,
}

impl<F: Family> Events<'_, F> {
    pub async fn next(&mut self) -> Option<Result<F::Event, ClientError>> {
        let frame = match self.client.channel.next().await? {
            Ok(frame) => frame,
            Err(error) => return Some(Err(error.into())),
        };
        Some(match decode_header::<ReplyHeader>(&frame) {
            Ok((ReplyHeader::Event { id }, body)) if id == self.id => {
                postcard::from_bytes(body).map_err(ClientError::from)
            }
            Ok(_) => Err(ClientError::UnexpectedFrame),
            Err(error) => Err(error.into()),
        })
    }
}
