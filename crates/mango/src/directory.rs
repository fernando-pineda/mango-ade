use mango_bus::SessionDirectory;
use mango_protocol::session::SessionId;
use mango_session::SessionService;

pub struct SessionTree(pub SessionService);

impl SessionDirectory for SessionTree {
    async fn contains(&self, session: SessionId) -> bool {
        self.0.contains(session)
    }

    async fn is_listed(&self, session: SessionId) -> bool {
        self.0.is_listed(session)
    }

    async fn subtree(&self, session: SessionId) -> Vec<SessionId> {
        self.0.subtree(session).unwrap_or_else(|error| {
            eprintln!("cannot read the session tree of {}: {error:?}", session.0);
            Vec::new()
        })
    }
}
