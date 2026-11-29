use std::collections::HashMap;
use std::future::Future;
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::Arc;

use mango_protocol::core::{Core, CoreRequest, CoreResponse};
use mango_protocol::{
    Family, FamilyId, FamilyVersionMismatch, ReplyHeader, RequestError, RequestId, encode,
};
use tokio::sync::{mpsc, watch};
use tokio_util::bytes::Bytes;

pub trait Service: Send + Sync + 'static {
    type Family: Family;

    fn handle(
        &self,
        request: <Self::Family as Family>::Request,
        events: EventSink<Self::Family>,
    ) -> impl Future<Output = <Self::Family as Family>::Response> + Send;
}

#[derive(Debug, thiserror::Error)]
pub enum SendError {
    #[error("channel closed")]
    ChannelClosed,
    #[error("event encoding failed: {0}")]
    Encode(#[from] postcard::Error),
}

pub struct EventSink<F> {
    id: RequestId,
    outbox: mpsc::Sender<Bytes>,
    response_queued: watch::Receiver<bool>,
    family: PhantomData<fn() -> F>,
}

impl<F> Clone for EventSink<F> {
    fn clone(&self) -> Self {
        Self {
            id: self.id,
            outbox: self.outbox.clone(),
            response_queued: self.response_queued.clone(),
            family: PhantomData,
        }
    }
}

impl<F: Family> EventSink<F> {
    pub async fn send(&self, event: F::Event) -> Result<(), SendError> {
        let frame = encode(&ReplyHeader::Event { id: self.id }, &event)?;
        let mut response_queued = self.response_queued.clone();
        response_queued
            .wait_for(|queued| *queued)
            .await
            .map_err(|_| SendError::ChannelClosed)?;
        self.outbox
            .send(frame)
            .await
            .map_err(|_| SendError::ChannelClosed)
    }

    pub async fn closed(&self) {
        self.outbox.closed().await;
    }
}

#[derive(Debug, thiserror::Error)]
#[error("family {0} is registered twice")]
pub struct DuplicateFamily(pub FamilyId);

type Call = Pin<Box<dyn Future<Output = ()> + Send>>;

pub(crate) trait ErasedService: Send + Sync {
    fn version(&self) -> u16;
    fn call(self: Arc<Self>, id: RequestId, body: Bytes, outbox: mpsc::Sender<Bytes>) -> Call;
}

impl<S: Service> ErasedService for S {
    fn version(&self) -> u16 {
        S::Family::VERSION
    }

    fn call(self: Arc<Self>, id: RequestId, body: Bytes, outbox: mpsc::Sender<Bytes>) -> Call {
        Box::pin(async move {
            let Ok(request) = postcard::from_bytes(&body) else {
                return reply_failure(&outbox, id, RequestError::Malformed).await;
            };
            let (queued, response_queued) = watch::channel(false);
            let events = EventSink {
                id,
                outbox: outbox.clone(),
                response_queued,
                family: PhantomData,
            };
            let response = self.handle(request, events).await;
            match encode(&ReplyHeader::Response { id }, &response) {
                Ok(frame) => {
                    if outbox.send(frame).await.is_ok() {
                        queued.send_replace(true);
                    }
                }
                Err(error) => eprintln!("response encoding failed: {error}"),
            }
        })
    }
}

pub(crate) async fn reply_failure(
    outbox: &mpsc::Sender<Bytes>,
    id: RequestId,
    error: RequestError,
) {
    match encode(&ReplyHeader::Failure { id, error }, &()) {
        Ok(frame) => {
            if outbox.send(frame).await.is_err() {
                eprintln!("failure reply dropped: channel closed");
            }
        }
        Err(error) => eprintln!("failure encoding failed: {error}"),
    }
}

pub struct Services {
    by_family: HashMap<FamilyId, Arc<dyn ErasedService>>,
}

impl Services {
    pub fn new() -> Self {
        let core: Arc<dyn ErasedService> = Arc::new(CoreService);
        Self {
            by_family: HashMap::from([(Core::ID, core)]),
        }
    }

    pub fn with<S: Service>(mut self, service: S) -> Result<Self, DuplicateFamily> {
        let family = S::Family::ID;
        if self.by_family.contains_key(&family) {
            return Err(DuplicateFamily(family));
        }
        self.by_family.insert(family, Arc::new(service));
        Ok(self)
    }

    pub(crate) fn route(
        &self,
        family: FamilyId,
        client_version: u16,
    ) -> Result<Arc<dyn ErasedService>, RequestError> {
        let service = self
            .by_family
            .get(&family)
            .ok_or(RequestError::UnsupportedFamily(family))?;
        let daemon_version = service.version();
        if daemon_version != client_version {
            return Err(RequestError::FamilyVersionMismatch(FamilyVersionMismatch {
                family,
                client: client_version,
                daemon: daemon_version,
            }));
        }
        Ok(service.clone())
    }
}

impl Default for Services {
    fn default() -> Self {
        Self::new()
    }
}

struct CoreService;

impl Service for CoreService {
    type Family = Core;

    async fn handle(&self, request: CoreRequest, _events: EventSink<Core>) -> CoreResponse {
        match request {
            CoreRequest::Ping => CoreResponse::Pong,
        }
    }
}
