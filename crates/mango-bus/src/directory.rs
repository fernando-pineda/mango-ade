use std::future::Future;

use mango_protocol::session::SessionId;

pub trait SessionDirectory: Send + Sync + 'static {
    fn contains(&self, session: SessionId) -> impl Future<Output = bool> + Send;
    fn is_listed(&self, session: SessionId) -> impl Future<Output = bool> + Send;
    fn subtree(&self, session: SessionId) -> impl Future<Output = Vec<SessionId>> + Send;
}
