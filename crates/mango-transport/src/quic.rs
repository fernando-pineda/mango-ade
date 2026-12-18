use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use quinn::rustls::crypto::{CryptoProvider, ring, verify_tls12_signature, verify_tls13_signature};
use quinn::rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use quinn::rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use quinn::rustls::{
    self, CertificateError, DigitallySignedStruct, DistinguishedName, SignatureScheme,
};
use quinn::{
    Connection, Endpoint, IdleTimeout, Incoming, RecvStream, SendStream, TransportConfig, VarInt,
};
use tokio::io::{AsyncWriteExt, Join};
use tokio::sync::mpsc;

use crate::identity::{IdentityError, IdentitySource, Peer, classify};

pub const QUIC_PORT: u16 = 62646;
const ALPN: &[u8] = b"mango/1";
const SERVER_NAME: &str = "mango";
const MAX_PENDING_INCOMING: usize = 64;
const MAX_PENDING_PER_SOURCE: usize = 4;
const KEEP_ALIVE: Duration = Duration::from_secs(15);
pub const QUIC_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const PRIVATE_FILE_MODE: u32 = 0o600;

#[derive(Debug, thiserror::Error)]
pub enum QuicError {
    #[error(transparent)]
    Identity(#[from] IdentityError),
    #[error("{0} is not one of the owner's Tailscale devices")]
    NotOwnerDevice(SocketAddr),
    #[error("host credential {path}: {source}")]
    Credential {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("TLS setup failed: {0}")]
    Tls(#[from] rustls::Error),
    #[error("certificate generation failed: {0}")]
    Certificate(#[from] rcgen::Error),
    #[error("QUIC setup failed: {0}")]
    Crypto(#[from] quinn::crypto::rustls::NoInitialCipherSuite),
    #[error("UDP socket on {address}: {source}")]
    Bind {
        address: SocketAddr,
        source: std::io::Error,
    },
    #[error(transparent)]
    Connect(#[from] quinn::ConnectError),
    #[error(transparent)]
    Connection(#[from] quinn::ConnectionError),
}

#[derive(Debug, Clone)]
pub struct HostCredentialPaths {
    cert: PathBuf,
    key: PathBuf,
}

impl HostCredentialPaths {
    pub fn beside(socket: &Path) -> Self {
        Self {
            cert: socket.with_file_name("mango-quic.crt"),
            key: socket.with_file_name("mango-quic.key"),
        }
    }

    fn remove(&self) {
        for path in [&self.cert, &self.key] {
            if let Err(error) = std::fs::remove_file(path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                eprintln!("could not remove {}: {error}", path.display());
            }
        }
    }
}

struct HostCredential {
    cert: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
}

impl HostCredential {
    fn generate() -> Result<Self, QuicError> {
        let certified = rcgen::generate_simple_self_signed(vec![SERVER_NAME.to_owned()])?;
        Ok(Self {
            cert: certified.cert.der().clone(),
            key: PrivatePkcs8KeyDer::from(certified.signing_key.serialize_der()),
        })
    }

    async fn write(&self, paths: &HostCredentialPaths) -> Result<(), QuicError> {
        write_private(&paths.key, self.key.secret_pkcs8_der()).await?;
        write_private(&paths.cert, self.cert.as_ref()).await
    }

    async fn read(paths: &HostCredentialPaths) -> Result<Self, QuicError> {
        Ok(Self {
            cert: CertificateDer::from(read_file(&paths.cert).await?),
            key: PrivatePkcs8KeyDer::from(read_file(&paths.key).await?),
        })
    }
}

async fn write_private(path: &Path, contents: &[u8]) -> Result<(), QuicError> {
    let credential_error = |source| QuicError::Credential {
        path: path.to_owned(),
        source,
    };
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return Err(credential_error(error));
        }
        _ => {}
    }
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(PRIVATE_FILE_MODE)
        .open(path)
        .await
        .map_err(credential_error)?;
    file.write_all(contents).await.map_err(credential_error)?;
    file.flush().await.map_err(credential_error)
}

async fn read_file(path: &Path) -> Result<Vec<u8>, QuicError> {
    tokio::fs::read(path)
        .await
        .map_err(|source| QuicError::Credential {
            path: path.to_owned(),
            source,
        })
}

#[derive(Clone)]
pub struct QuicConnection(Connection);

impl QuicConnection {
    pub fn remote_address(&self) -> SocketAddr {
        self.0.remote_address()
    }

    pub fn stable_id(&self) -> usize {
        self.0.stable_id()
    }

    pub fn is_closed(&self) -> bool {
        self.0.close_reason().is_some()
    }

    pub fn close(&self) {
        self.0.close(0u32.into(), b"closed");
    }

    pub async fn accept_channel(&self) -> Result<Join<RecvStream, SendStream>, QuicError> {
        let (send, recv) = self.0.accept_bi().await?;
        Ok(tokio::io::join(recv, send))
    }

    pub async fn open_channel(&self) -> Result<Join<RecvStream, SendStream>, QuicError> {
        let (send, recv) = self.0.open_bi().await?;
        Ok(tokio::io::join(recv, send))
    }
}

pub struct QuicListener {
    endpoint: Endpoint,
    authorized: mpsc::Receiver<Connection>,
    credential: HostCredentialPaths,
}

impl QuicListener {
    pub async fn bind<I: IdentitySource>(
        identity: Arc<I>,
        port: u16,
        credential_paths: HostCredentialPaths,
    ) -> Result<Self, QuicError> {
        let local = identity.local().await?;
        let address = SocketAddr::new(IpAddr::V4(local.ipv4), port);
        let credential = HostCredential::generate()?;
        let configs = ServerConfigs {
            own_device: Arc::new(server_config(&credential, None)?),
            this_host: Arc::new(server_config(&credential, Some(credential.cert.clone()))?),
        };
        credential.write(&credential_paths).await?;
        let endpoint = match Endpoint::server((*configs.own_device).clone(), address) {
            Ok(endpoint) => endpoint,
            Err(source) => {
                credential_paths.remove();
                return Err(QuicError::Bind { address, source });
            }
        };
        let (authorize, authorized) = mpsc::channel(MAX_PENDING_INCOMING);
        tokio::spawn(admit(endpoint.clone(), identity, configs, authorize));
        Ok(Self {
            endpoint,
            authorized,
            credential: credential_paths,
        })
    }

    pub fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.endpoint.local_addr()
    }

    pub async fn accept(&mut self) -> Option<QuicConnection> {
        self.authorized.recv().await.map(QuicConnection)
    }
}

impl Drop for QuicListener {
    fn drop(&mut self) {
        self.endpoint.close(0u32.into(), b"daemon stopped");
        self.credential.remove();
    }
}

pub async fn connect_quic<I: IdentitySource>(
    identity: &I,
    address: SocketAddr,
    credential_paths: &HostCredentialPaths,
) -> Result<QuicConnection, QuicError> {
    let credential = match classify(identity, address).await? {
        Peer::OwnDevice => None,
        Peer::ThisHost => Some(HostCredential::read(credential_paths).await?),
        Peer::Stranger => return Err(QuicError::NotOwnerDevice(address)),
    };
    let unspecified = match address.ip() {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    };
    let bind = SocketAddr::new(unspecified, 0);
    let endpoint = Endpoint::client(bind).map_err(|source| QuicError::Bind {
        address: bind,
        source,
    })?;
    let connection = endpoint
        .connect_with(client_config(credential)?, address, SERVER_NAME)?
        .await?;
    Ok(QuicConnection(connection))
}

#[derive(Clone)]
struct ServerConfigs {
    own_device: Arc<quinn::ServerConfig>,
    this_host: Arc<quinn::ServerConfig>,
}

type PendingChecks = Arc<Mutex<HashMap<IpAddr, usize>>>;

struct PendingCheck {
    pending: PendingChecks,
    source: IpAddr,
}

impl PendingCheck {
    fn start(pending: &PendingChecks, source: IpAddr) -> Option<Self> {
        let mut counts = pending.lock().unwrap_or_else(PoisonError::into_inner);
        let count = counts.entry(source).or_default();
        if *count >= MAX_PENDING_PER_SOURCE {
            return None;
        }
        *count += 1;
        Some(Self {
            pending: pending.clone(),
            source,
        })
    }
}

impl Drop for PendingCheck {
    fn drop(&mut self) {
        let mut counts = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = counts.get_mut(&self.source) {
            *count -= 1;
            if *count == 0 {
                counts.remove(&self.source);
            }
        }
    }
}

async fn admit<I: IdentitySource>(
    endpoint: Endpoint,
    identity: Arc<I>,
    configs: ServerConfigs,
    authorize: mpsc::Sender<Connection>,
) {
    let pending = PendingChecks::default();
    while let Some(incoming) = endpoint.accept().await {
        if !incoming.remote_address_validated() {
            if let Err(error) = incoming.retry() {
                error.into_incoming().ignore();
            }
            continue;
        }
        let Some(check) = PendingCheck::start(&pending, incoming.remote_address().ip()) else {
            incoming.refuse();
            continue;
        };
        tokio::spawn(admit_one(
            incoming,
            identity.clone(),
            configs.clone(),
            authorize.clone(),
            check,
        ));
    }
}

async fn admit_one<I: IdentitySource>(
    incoming: Incoming,
    identity: Arc<I>,
    configs: ServerConfigs,
    authorize: mpsc::Sender<Connection>,
    check: PendingCheck,
) {
    let peer = incoming.remote_address();
    let verdict = classify(identity.as_ref(), peer).await;
    drop(check);
    let accepted = match verdict {
        Ok(Peer::OwnDevice) => incoming.accept_with(configs.own_device),
        Ok(Peer::ThisHost) => incoming.accept_with(configs.this_host),
        Ok(Peer::Stranger) => {
            eprintln!("refused {peer}: not one of the owner's devices");
            return incoming.refuse();
        }
        Err(error) => {
            eprintln!("refused {peer}: {error}");
            return incoming.refuse();
        }
    };
    let connection = match accepted {
        Ok(connecting) => connecting.await,
        Err(error) => Err(error),
    };
    match connection {
        Ok(connection) => {
            if authorize.send(connection).await.is_err() {
                eprintln!("dropped {peer}: listener closed");
            }
        }
        Err(error) => eprintln!("connection from {peer} failed: {error}"),
    }
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(ring::default_provider())
}

fn server_config(
    credential: &HostCredential,
    required_client: Option<CertificateDer<'static>>,
) -> Result<quinn::ServerConfig, QuicError> {
    let provider = provider();
    let builder = rustls::ServerConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])?;
    let builder = match required_client {
        Some(cert) => builder.with_client_cert_verifier(Arc::new(PinnedCert {
            provider,
            pinned: Some(cert),
        })),
        None => builder.with_no_client_auth(),
    };
    let mut tls = builder.with_single_cert(
        vec![credential.cert.clone()],
        credential.key.clone_key().into(),
    )?;
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let mut config = quinn::ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(tls)?));
    config.max_incoming(MAX_PENDING_INCOMING);
    config.transport_config(transport());
    Ok(config)
}

fn client_config(credential: Option<HostCredential>) -> Result<quinn::ClientConfig, QuicError> {
    let provider = provider();
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous();
    let mut tls = match credential {
        Some(credential) => builder
            .with_custom_certificate_verifier(Arc::new(PinnedCert {
                provider,
                pinned: Some(credential.cert.clone()),
            }))
            .with_client_auth_cert(vec![credential.cert], credential.key.into())?,
        None => builder
            .with_custom_certificate_verifier(Arc::new(PinnedCert {
                provider,
                pinned: None,
            }))
            .with_no_client_auth(),
    };
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let mut config = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(tls)?));
    config.transport_config(transport());
    Ok(config)
}

fn transport() -> Arc<TransportConfig> {
    let idle_ms = u32::try_from(QUIC_IDLE_TIMEOUT.as_millis()).unwrap_or(u32::MAX);
    let mut transport = TransportConfig::default();
    transport
        .keep_alive_interval(Some(KEEP_ALIVE))
        .max_idle_timeout(Some(IdleTimeout::from(VarInt::from_u32(idle_ms))));
    Arc::new(transport)
}

#[derive(Debug)]
struct PinnedCert {
    provider: Arc<CryptoProvider>,
    pinned: Option<CertificateDer<'static>>,
}

impl PinnedCert {
    fn check(&self, end_entity: &CertificateDer<'_>) -> Result<(), rustls::Error> {
        match &self.pinned {
            Some(pinned) if pinned != end_entity => Err(rustls::Error::InvalidCertificate(
                CertificateError::UnknownIssuer,
            )),
            _ => Ok(()),
        }
    }

    fn tls12(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn tls13(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

impl ServerCertVerifier for PinnedCert {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        self.check(end_entity)
            .map(|()| ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.tls12(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.tls13(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.schemes()
    }
}

impl ClientCertVerifier for PinnedCert {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        self.check(end_entity)
            .map(|()| ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.tls12(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.tls13(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.schemes()
    }
}
