use std::sync::Arc;

use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

pub const DEFAULT_ENDPOINT: &str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

pub type Socket = WebSocketStream<Box<dyn Io>>;

pub async fn connect(endpoint: &str, key: &str) -> Result<Socket, String> {
    let mut request = endpoint
        .into_client_request()
        .map_err(|error| format!("invalid Gemini Live address: {error}"))?;
    let mut header = HeaderValue::from_str(key)
        .map_err(|_| "the Gemini API key has invalid characters".to_owned())?;
    header.set_sensitive(true);
    request.headers_mut().insert("x-goog-api-key", header);
    let uri = request.uri();
    let host = uri
        .host()
        .ok_or_else(|| "the Gemini Live address has no host".to_owned())?
        .to_owned();
    let tls = uri.scheme_str() == Some("wss");
    let port = uri.port_u16().unwrap_or(if tls { 443 } else { 80 });
    let tcp = TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|error| format!("cannot reach {host}: {error}"))?;
    tcp.set_nodelay(true)
        .map_err(|error| format!("cannot configure the connection: {error}"))?;
    let stream: Box<dyn Io> = if tls {
        let name = ServerName::try_from(host.clone())
            .map_err(|error| format!("invalid host {host}: {error}"))?;
        Box::new(
            TlsConnector::from(Arc::new(tls_config()?))
                .connect(name, tcp)
                .await
                .map_err(|error| format!("TLS with {host} failed: {error}"))?,
        )
    } else {
        Box::new(tcp)
    };
    tokio_tungstenite::client_async(request, stream)
        .await
        .map(|(socket, _)| socket)
        .map_err(|error| refused(&error))
}

fn tls_config() -> Result<ClientConfig, String> {
    ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .and_then(BuilderVerifierExt::with_platform_verifier)
        .map(|builder| builder.with_no_client_auth())
        .map_err(|error| format!("cannot set up TLS: {error}"))
}

fn refused(error: &WsError) -> String {
    match error {
        WsError::Http(response) => {
            let body = response
                .body()
                .as_deref()
                .map(String::from_utf8_lossy)
                .unwrap_or_default();
            format!(
                "Gemini Live refused the connection ({}): {}",
                response.status(),
                body.trim()
            )
        }
        other => format!("Gemini Live connection failed: {other}"),
    }
}
