use std::future::Future;

use mango_protocol::session::SessionId;

#[derive(Debug)]
pub struct TypingFailed;

pub trait Typist: Send + Sync + 'static {
    fn type_text(
        &self,
        session: SessionId,
        text: &str,
    ) -> impl Future<Output = Result<(), TypingFailed>> + Send;
}
