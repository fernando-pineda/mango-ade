use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use mango_transport::{
    HostCredentialPaths, IdentityError, IdentitySource, LocalNode, QuicListener, UserId,
    connect_quic,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
async fn every_connect_binds_a_fresh_udp_socket_so_a_dead_one_is_never_reused() {
    let dir = std::env::temp_dir().join(format!("mango-transport-rebind-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let credential = HostCredentialPaths::beside(&dir.join("mango.sock"));
    let mut listener = QuicListener::bind(Arc::new(Loopback), 0, credential.clone())
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();

    let first = connect_quic(&Loopback, address, &credential).await.unwrap();
    let first_seen = listener.accept().await.unwrap().remote_address();
    first.close();
    let second = connect_quic(&Loopback, address, &credential).await.unwrap();
    let accepted = listener.accept().await.unwrap();

    assert!(first.is_closed());
    assert_ne!(first_seen.port(), accepted.remote_address().port());
    let mut sent = second.open_channel().await.unwrap();
    sent.write_all(b"ping").await.unwrap();
    let mut received = accepted.accept_channel().await.unwrap();
    let mut buffer = [0_u8; 4];
    received.read_exact(&mut buffer).await.unwrap();
    assert_eq!(&buffer, b"ping");

    drop(listener);
    std::fs::remove_dir_all(&dir).unwrap();
}
