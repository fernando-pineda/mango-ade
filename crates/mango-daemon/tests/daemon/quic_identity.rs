use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use mango_client::{Client, ClientError};
use mango_daemon::Services;
use mango_protocol::core::{Core, CoreRequest, CoreResponse};
use mango_transport::{HostCredentialPaths, IdentityError, QuicError, QuicListener, connect_quic};
use quinn::crypto::rustls::QuicClientConfig;
use quinn::rustls::client::ResolvesClientCert;
use quinn::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use quinn::rustls::crypto::{CryptoProvider, ring, verify_tls12_signature, verify_tls13_signature};
use quinn::rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use quinn::rustls::sign::CertifiedKey;
use quinn::rustls::{self, DigitallySignedStruct, SignatureScheme};
use quinn::{ConnectionError, TransportErrorCode};

use crate::support::{Daemon, FakeIdentity, OWNER, STRANGER, TempDir, Whois, free_udp_port};

const DAEMON_ON_CLIENT_ADDRESS: Ipv4Addr = Ipv4Addr::LOCALHOST;
const CLIENT_TAILNET_IP: Ipv4Addr = Ipv4Addr::new(100, 64, 0, 9);
const OTHER_LOOPBACK: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 2);
const POLL: Duration = Duration::from_millis(20);
const RETRY: Duration = Duration::from_secs(10);
const CREDENTIAL_FILES: [&str; 2] = ["mango-quic.crt", "mango-quic.key"];
const PER_SOURCE_LIMIT: usize = 4;
const HANDSHAKE_VERDICT: Duration = Duration::from_secs(2);

fn trusting_client() -> FakeIdentity {
    FakeIdentity::owner_at(CLIENT_TAILNET_IP).whois(Whois::User(OWNER))
}

async fn daemon_behind_whois(whois: Whois) -> (Daemon, FakeIdentity) {
    let identity = FakeIdentity::owner_at(OTHER_LOOPBACK).whois(whois);
    let daemon = Daemon::start(identity.clone(), Services::new()).await;
    daemon.wait_for_network().await;
    (daemon, identity)
}

async fn ping_as(
    client: FakeIdentity,
    address: SocketAddr,
    credential: HostCredentialPaths,
) -> Result<CoreResponse, ClientError> {
    let mut client = Client::connect_quic(&client, address, &credential).await?;
    client.request::<Core>(CoreRequest::Ping).await
}

async fn ping(daemon: &Daemon) -> Result<CoreResponse, ClientError> {
    ping_as(trusting_client(), daemon.quic, daemon.credential.clone()).await
}

fn assert_refused(result: Result<CoreResponse, ClientError>) {
    let Err(ClientError::Quic(QuicError::Connection(ConnectionError::ConnectionClosed(close)))) =
        result
    else {
        panic!("expected the daemon to refuse the connection, got {result:?}");
    };
    assert_eq!(close.error_code, TransportErrorCode::CONNECTION_REFUSED);
}

fn mode(path: &Path) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[tokio::test]
async fn listener_binds_the_tailscale_ipv4_address_and_given_port() {
    let dir = TempDir::new();
    let port = free_udp_port(OTHER_LOOPBACK);
    let listener = QuicListener::bind(
        Arc::new(FakeIdentity::owner_at(OTHER_LOOPBACK)),
        port,
        HostCredentialPaths::beside(&dir.path().join("mango.sock")),
    )
    .await
    .unwrap();
    assert_eq!(
        listener.local_addr().unwrap(),
        SocketAddr::new(IpAddr::V4(OTHER_LOOPBACK), port)
    );
}

#[tokio::test]
async fn listener_without_a_local_identity_does_not_bind() {
    let dir = TempDir::new();
    let identity = FakeIdentity::owner_at(OTHER_LOOPBACK).failing_locals(1);
    let Err(error) = QuicListener::bind(
        Arc::new(identity),
        free_udp_port(OTHER_LOOPBACK),
        HostCredentialPaths::beside(&dir.path().join("mango.sock")),
    )
    .await
    else {
        panic!("expected the bind to fail");
    };
    assert!(matches!(
        error,
        QuicError::Identity(IdentityError::NotRunning(_))
    ));
    assert!(fs::read_dir(dir.path()).unwrap().next().is_none());
}

#[tokio::test]
async fn owner_device_pings_over_quic() {
    let (daemon, identity) = daemon_behind_whois(Whois::User(OWNER)).await;
    assert_eq!(ping(&daemon).await.unwrap(), CoreResponse::Pong);
    assert_eq!(identity.whois_calls(), 1);
}

#[tokio::test]
async fn peer_unknown_to_tailscale_is_refused() {
    let (daemon, identity) = daemon_behind_whois(Whois::Unknown).await;
    assert_refused(ping(&daemon).await);
    assert_eq!(identity.whois_calls(), 1);
}

#[tokio::test]
async fn device_of_another_user_is_refused() {
    let (daemon, identity) = daemon_behind_whois(Whois::User(STRANGER)).await;
    assert_refused(ping(&daemon).await);
    assert_eq!(identity.whois_calls(), 1);
}

#[tokio::test]
async fn failed_whois_is_refused() {
    let (daemon, identity) = daemon_behind_whois(Whois::Fails).await;
    assert_refused(ping(&daemon).await);
    assert_eq!(identity.whois_calls(), 1);
}

async fn daemon_on_client_address() -> Daemon {
    let daemon = Daemon::start(
        FakeIdentity::owner_at(DAEMON_ON_CLIENT_ADDRESS),
        Services::new(),
    )
    .await;
    daemon.wait_for_network().await;
    daemon
}

fn same_host_client() -> FakeIdentity {
    FakeIdentity::owner_at(DAEMON_ON_CLIENT_ADDRESS)
}

#[tokio::test]
async fn same_host_client_with_the_host_credential_pings() {
    let daemon = daemon_on_client_address().await;
    let pong = ping_as(same_host_client(), daemon.quic, daemon.credential.clone()).await;
    assert_eq!(pong.unwrap(), CoreResponse::Pong);
}

#[derive(Debug)]
struct AnyServer(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyServer {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

struct Presented {
    cert: Vec<u8>,
    key: Vec<u8>,
}

fn credential_of(daemon: &Daemon) -> Presented {
    let [cert, key] =
        CREDENTIAL_FILES.map(|name| fs::read(daemon.socket.with_file_name(name)).unwrap());
    Presented { cert, key }
}

#[derive(Debug)]
struct PresentAnyPair(Arc<CertifiedKey>);

impl ResolvesClientCert for PresentAnyPair {
    fn resolve(
        &self,
        _root_hint_subjects: &[&[u8]],
        _sigschemes: &[SignatureScheme],
    ) -> Option<Arc<CertifiedKey>> {
        Some(self.0.clone())
    }

    fn has_certs(&self) -> bool {
        true
    }
}

async fn handshake_presenting(
    address: SocketAddr,
    presented: Option<Presented>,
) -> Option<ConnectionError> {
    let provider = Arc::new(ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyServer(provider.clone())));
    let mut tls = match presented {
        Some(Presented { cert, key }) => {
            let signing_key = provider
                .key_provider
                .load_private_key(PrivatePkcs8KeyDer::from(key).into())
                .unwrap();
            let pair = CertifiedKey::new(vec![CertificateDer::from(cert)], signing_key);
            builder.with_client_cert_resolver(Arc::new(PresentAnyPair(Arc::new(pair))))
        }
        None => builder.with_no_client_auth(),
    };
    tls.alpn_protocols = vec![b"mango/1".to_vec()];
    let config = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(tls).unwrap()));
    let endpoint = quinn::Endpoint::client((Ipv4Addr::UNSPECIFIED, 0).into()).unwrap();
    let connecting = endpoint.connect_with(config, address, "mango").unwrap();
    match connecting.await {
        Ok(connection) => tokio::time::timeout(HANDSHAKE_VERDICT, connection.closed())
            .await
            .ok(),
        Err(error) => Some(error),
    }
}

fn assert_tls_rejected(error: Option<ConnectionError>) {
    let Some(ConnectionError::ConnectionClosed(close)) = error else {
        panic!("expected the daemon to close the handshake, got {error:?}");
    };
    assert!(close.error_code != TransportErrorCode::CONNECTION_REFUSED);
    assert!(close.error_code != TransportErrorCode::NO_ERROR);
}

#[tokio::test]
async fn same_host_client_presenting_another_daemons_credential_is_refused() {
    let daemon = daemon_on_client_address().await;
    let other = daemon_on_client_address().await;
    assert_tls_rejected(handshake_presenting(daemon.quic, Some(credential_of(&other))).await);
}

#[tokio::test]
async fn same_host_client_presenting_the_certificate_with_another_key_is_refused() {
    let daemon = daemon_on_client_address().await;
    let other = daemon_on_client_address().await;
    let forged = Presented {
        cert: credential_of(&daemon).cert,
        key: credential_of(&other).key,
    };
    assert_tls_rejected(handshake_presenting(daemon.quic, Some(forged)).await);
}

#[tokio::test]
async fn same_host_client_presenting_no_credential_is_refused() {
    let daemon = daemon_on_client_address().await;
    assert_tls_rejected(handshake_presenting(daemon.quic, None).await);
}

#[tokio::test]
async fn raw_client_presenting_the_host_credential_is_accepted() {
    let daemon = daemon_on_client_address().await;
    let error = handshake_presenting(daemon.quic, Some(credential_of(&daemon))).await;
    assert!(
        error.is_none(),
        "expected the connection to stay open, got {error:?}"
    );
}

#[tokio::test]
async fn same_host_client_without_the_host_credential_names_the_missing_file() {
    let daemon = daemon_on_client_address().await;
    let empty = TempDir::new();
    let paths = HostCredentialPaths::beside(&empty.path().join("mango.sock"));
    let result = ping_as(same_host_client(), daemon.quic, paths).await;
    let Err(ClientError::Quic(QuicError::Credential { path, .. })) = result else {
        panic!("expected a missing credential error, got {result:?}");
    };
    assert!(path.starts_with(empty.path()));
}

#[tokio::test]
async fn host_credential_is_private_and_removed_on_shutdown() {
    let daemon = daemon_on_client_address().await;
    let files = CREDENTIAL_FILES.map(|name| daemon.socket.with_file_name(name));
    for file in &files {
        assert_eq!(mode(file), 0o600);
    }
    daemon.stop().await.unwrap();
    for file in &files {
        assert!(!file.exists());
    }
}

#[tokio::test]
async fn client_refuses_a_daemon_that_is_not_an_owner_device() {
    let (daemon, identity) = daemon_behind_whois(Whois::User(OWNER)).await;
    let suspicious = FakeIdentity::owner_at(CLIENT_TAILNET_IP).whois(Whois::User(STRANGER));
    let Err(error) = Client::connect_quic(&suspicious, daemon.quic, &daemon.credential).await
    else {
        panic!("expected the client to refuse the daemon");
    };
    assert!(
        matches!(error, ClientError::Quic(QuicError::NotOwnerDevice(address)) if address == daemon.quic)
    );
    assert_eq!(identity.whois_calls(), 0);
}

async fn daemon_with_stalled_whois(calls: usize) -> (Daemon, FakeIdentity) {
    let identity = FakeIdentity::owner_at(OTHER_LOOPBACK)
        .whois(Whois::User(OWNER))
        .stall_whois_calls(calls);
    let daemon = Daemon::start(identity.clone(), Services::new()).await;
    daemon.wait_for_network().await;
    (daemon, identity)
}

async fn wait_for_whois_calls(identity: &FakeIdentity, calls: usize) {
    while identity.whois_calls() < calls {
        tokio::time::sleep(POLL).await;
    }
}

#[tokio::test]
async fn stalled_identity_check_does_not_block_other_clients() {
    let (daemon, identity) = daemon_with_stalled_whois(1).await;
    let stalled = tokio::spawn(ping_as(
        trusting_client(),
        daemon.quic,
        daemon.credential.clone(),
    ));
    wait_for_whois_calls(&identity, 1).await;
    assert_eq!(ping(&daemon).await.unwrap(), CoreResponse::Pong);
    assert!(!stalled.is_finished());
    stalled.abort();
}

#[tokio::test]
async fn one_source_cannot_hold_more_than_its_share_of_pending_checks() {
    let (daemon, identity) = daemon_with_stalled_whois(usize::MAX).await;
    let stalled: Vec<_> = (0..PER_SOURCE_LIMIT)
        .map(|_| {
            tokio::spawn(ping_as(
                trusting_client(),
                daemon.quic,
                daemon.credential.clone(),
            ))
        })
        .collect();
    wait_for_whois_calls(&identity, PER_SOURCE_LIMIT).await;
    assert_refused(ping(&daemon).await);
    assert_eq!(identity.whois_calls(), PER_SOURCE_LIMIT);
    for client in stalled {
        client.abort();
    }
}

#[tokio::test(start_paused = true)]
async fn network_listener_appears_once_tailscale_is_up() {
    let identity = FakeIdentity::owner_at(OTHER_LOOPBACK).failing_locals(2);
    let daemon = Daemon::start(identity, Services::new()).await;
    tokio::time::sleep(RETRY / 2).await;
    assert!(std::net::UdpSocket::bind(daemon.quic).is_ok());
    tokio::time::sleep(RETRY * 2).await;
    daemon.wait_for_network().await;
}

#[tokio::test]
async fn multiple_clients_multiplex_over_a_single_quic_connection() {
    let (daemon, identity) = daemon_behind_whois(Whois::User(OWNER)).await;

    let connection = connect_quic(&trusting_client(), daemon.quic, &daemon.credential)
        .await
        .expect("quic connection established");
    assert!(!connection.is_closed());

    let mut first = Client::from_quic(connection.clone())
        .await
        .expect("first multiplexed client");
    let mut second = Client::from_quic(connection.clone())
        .await
        .expect("second multiplexed client");

    assert_eq!(
        first.request::<Core>(CoreRequest::Ping).await.unwrap(),
        CoreResponse::Pong
    );
    assert_eq!(
        second.request::<Core>(CoreRequest::Ping).await.unwrap(),
        CoreResponse::Pong
    );

    drop(first);
    let mut third = Client::from_quic(connection.clone())
        .await
        .expect("third sequential multiplexed client");
    assert_eq!(
        third.request::<Core>(CoreRequest::Ping).await.unwrap(),
        CoreResponse::Pong
    );
    assert_eq!(identity.whois_calls(), 1);

    connection.close();
    assert!(connection.is_closed());
}
