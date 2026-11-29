use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::Arc;

use mango_transport::{
    HostCredentialPaths, IdentityError, IdentitySource, LocalNode, QuicError, QuicListener, UserId,
};

struct Loopback;

impl IdentitySource for Loopback {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1),
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[tokio::test]
async fn failed_bind_removes_the_host_credential() {
    let dir = std::env::temp_dir().join(format!("mango-transport-bind-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let taken = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = taken.local_addr().unwrap().port();
    let credential = HostCredentialPaths::beside(&dir.join("mango.sock"));

    let error = QuicListener::bind(Arc::new(Loopback), port, credential)
        .await
        .err()
        .unwrap();

    assert!(matches!(error, QuicError::Bind { .. }));
    assert!(!dir.join("mango-quic.crt").exists());
    assert!(!dir.join("mango-quic.key").exists());
    std::fs::remove_dir_all(&dir).unwrap();
}
