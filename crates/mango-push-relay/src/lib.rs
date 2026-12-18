mod limiter;

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Instant;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, State};
use axum::http::header::{AUTHORIZATION, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use mango_push::{
    ApnsClient, RELAY_PATH, RegisteredDevice, RelayPush, RelayReply, RelayStatus, SendOutcome,
    normalize_token,
};
use ring::digest::{Digest, SHA256, digest};
use serde_json::{Value, json};
use tokio::net::TcpListener;

use crate::limiter::Limiter;

pub const MAX_PAYLOAD_BYTES: usize = 4096;
pub const DEVICE_PUSHES_PER_MINUTE: u32 = 30;
pub const IP_REQUESTS_PER_MINUTE: u32 = 120;
pub const ENV_LISTEN: &str = "MANGO_PUSH_RELAY_LISTEN";
pub const ENV_PORT: &str = "PORT";
pub const ENV_TOKEN: &str = "MANGO_PUSH_RELAY_TOKEN";
pub const ENV_ALLOW_UNAUTHENTICATED: &str = "MANGO_PUSH_RELAY_ALLOW_UNAUTHENTICATED";
pub const ENV_TRUST_PROXY: &str = "MANGO_PUSH_RELAY_TRUST_PROXY";
const DEFAULT_PORT: u16 = 8080;
const MAX_BODY_BYTES: usize = 16 * 1024;
const TOKEN_PREFIX_CHARS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub listen: SocketAddr,
    pub token: Option<String>,
    pub trust_proxy: bool,
    pub device_per_minute: u32,
    pub ip_per_minute: u32,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SettingsError {
    #[error(
        "{ENV_TOKEN} is not set; set it, or set {ENV_ALLOW_UNAUTHENTICATED}=1 for local testing only"
    )]
    Unauthenticated,
    #[error("invalid listen address {0:?}")]
    Listen(String),
}

impl Settings {
    pub fn from_env() -> Result<Self, SettingsError> {
        Self::resolve(|name| std::env::var(name).ok())
    }

    fn resolve(env: impl Fn(&str) -> Option<String>) -> Result<Self, SettingsError> {
        let set = |name: &str| {
            env(name)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let listen = match (set(ENV_LISTEN), set(ENV_PORT)) {
            (Some(listen), _) => listen,
            (None, Some(port)) => format!("0.0.0.0:{port}"),
            (None, None) => format!("0.0.0.0:{DEFAULT_PORT}"),
        };
        let listen = listen
            .parse()
            .map_err(|_| SettingsError::Listen(listen.clone()))?;
        let token = set(ENV_TOKEN);
        if token.is_none() && set(ENV_ALLOW_UNAUTHENTICATED).as_deref() != Some("1") {
            return Err(SettingsError::Unauthenticated);
        }
        Ok(Self {
            listen,
            token,
            trust_proxy: set(ENV_TRUST_PROXY).as_deref() == Some("1"),
            device_per_minute: DEVICE_PUSHES_PER_MINUTE,
            ip_per_minute: IP_REQUESTS_PER_MINUTE,
        })
    }
}

struct Relay {
    apns: ApnsClient,
    token: Option<Digest>,
    trust_proxy: bool,
    devices: Limiter<String>,
    addresses: Limiter<IpAddr>,
}

pub fn router(apns: ApnsClient, settings: &Settings) -> Router {
    let relay = Relay {
        apns,
        token: settings
            .token
            .as_deref()
            .map(|token| digest(&SHA256, token.as_bytes())),
        trust_proxy: settings.trust_proxy,
        devices: Limiter::per_minute(settings.device_per_minute),
        addresses: Limiter::per_minute(settings.ip_per_minute),
    };
    Router::new()
        .route("/health", get(health))
        .route(RELAY_PATH, post(push))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(Arc::new(relay))
}

pub async fn serve(
    listener: TcpListener,
    router: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "apns": true }))
}

async fn push(
    State(relay): State<Arc<Relay>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let now = Instant::now();
    let address = client_address(&headers, peer, relay.trust_proxy);
    if let Err(wait) = relay.addresses.take(address, now) {
        return rate_limited(wait);
    }
    if !relay.authorized(&headers) {
        return reply(StatusCode::UNAUTHORIZED, RelayStatus::Unauthorized, None);
    }
    let request: RelayPush = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return rejected(format!("malformed request: {error}")),
    };
    let token = match normalize_token(&request.token) {
        Ok(token) => token,
        Err(error) => return rejected(error.to_string()),
    };
    if let Err(reason) = validate_payload(&request.payload) {
        return rejected(reason);
    }
    if let Err(wait) = relay.devices.take(token.clone(), now) {
        return rate_limited(wait);
    }
    let device = RegisteredDevice {
        token,
        environment: request.environment,
        device_name: None,
        updated_at_ms: 0,
    };
    let outcome = relay
        .apns
        .send(&device, &request.payload, request.push_type)
        .await;
    let shown = token_prefix(&device.token);
    match outcome {
        SendOutcome::Delivered => {
            eprintln!("relay: delivered {:?} push to {shown}", request.push_type);
            reply(StatusCode::OK, RelayStatus::Delivered, None)
        }
        SendOutcome::PruneToken { status, reason } => {
            eprintln!("relay: APNs refused token {shown} (status {status}, reason {reason:?})");
            reply(StatusCode::GONE, RelayStatus::InvalidToken, reason)
        }
        SendOutcome::Rejected { status, reason } => {
            eprintln!("relay: APNs rejected push to {shown} (status {status}, reason {reason:?})");
            reply(
                StatusCode::BAD_GATEWAY,
                RelayStatus::Rejected,
                Some(reason.unwrap_or_else(|| format!("APNs status {status}"))),
            )
        }
        SendOutcome::TransportError(error) => {
            eprintln!("relay: APNs request for {shown} failed: {error}");
            reply(
                StatusCode::BAD_GATEWAY,
                RelayStatus::Failed,
                Some("APNs request failed".to_owned()),
            )
        }
    }
}

impl Relay {
    fn authorized(&self, headers: &HeaderMap) -> bool {
        let Some(expected) = &self.token else {
            return true;
        };
        headers
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .is_some_and(|given| digest(&SHA256, given.as_bytes()).as_ref() == expected.as_ref())
    }
}

fn client_address(headers: &HeaderMap, peer: SocketAddr, trust_proxy: bool) -> IpAddr {
    let forwarded = trust_proxy
        .then(|| headers.get_all("x-forwarded-for").iter().next_back())
        .flatten()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit(',').next())
        .and_then(|last| last.trim().parse().ok());
    forwarded.unwrap_or_else(|| peer.ip())
}

fn validate_payload(payload: &Value) -> Result<(), String> {
    let Some(object) = payload.as_object() else {
        return Err("payload must be a JSON object".to_owned());
    };
    if !object.get("aps").is_some_and(Value::is_object) {
        return Err("payload must contain an aps object".to_owned());
    }
    let size = serde_json::to_vec(payload).map_or(usize::MAX, |bytes| bytes.len());
    if size > MAX_PAYLOAD_BYTES {
        return Err(format!(
            "payload is {size} bytes; APNs allows at most {MAX_PAYLOAD_BYTES}"
        ));
    }
    Ok(())
}

fn token_prefix(token: &str) -> String {
    format!("{}…", &token[..TOKEN_PREFIX_CHARS.min(token.len())])
}

fn reply(code: StatusCode, status: RelayStatus, reason: Option<String>) -> Response {
    (code, Json(RelayReply { status, reason })).into_response()
}

fn rejected(reason: String) -> Response {
    reply(StatusCode::BAD_REQUEST, RelayStatus::Rejected, Some(reason))
}

fn rate_limited(wait: std::time::Duration) -> Response {
    let seconds = wait.as_secs() + u64::from(wait.subsec_nanos() > 0);
    let mut response = reply(
        StatusCode::TOO_MANY_REQUESTS,
        RelayStatus::RateLimited,
        None,
    );
    response
        .headers_mut()
        .insert(RETRY_AFTER, HeaderValue::from(seconds.max(1)));
    response
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        move |name| map.get(name).cloned()
    }

    #[test]
    fn refuses_to_start_without_a_token_unless_explicitly_allowed() {
        assert_eq!(
            Settings::resolve(env(&[])),
            Err(SettingsError::Unauthenticated)
        );
        let open = Settings::resolve(env(&[(ENV_ALLOW_UNAUTHENTICATED, "1")])).unwrap();
        assert_eq!(open.token, None);
        assert_eq!(open.listen, "0.0.0.0:8080".parse().unwrap());
        let locked = Settings::resolve(env(&[(ENV_TOKEN, "secret"), (ENV_PORT, "10000")])).unwrap();
        assert_eq!(locked.token.as_deref(), Some("secret"));
        assert_eq!(locked.listen, "0.0.0.0:10000".parse().unwrap());
        assert!(!locked.trust_proxy);
        let proxied = Settings::resolve(env(&[
            (ENV_TOKEN, "secret"),
            (ENV_LISTEN, "127.0.0.1:9"),
            (ENV_TRUST_PROXY, "1"),
        ]))
        .unwrap();
        assert_eq!(proxied.listen, "127.0.0.1:9".parse().unwrap());
        assert!(proxied.trust_proxy);
    }

    #[test]
    fn payload_must_be_an_object_with_aps_and_fit_the_apns_limit() {
        assert!(validate_payload(&json!({ "aps": { "content-available": 1 } })).is_ok());
        assert!(validate_payload(&json!([1])).is_err());
        assert!(validate_payload(&json!({ "kind": "bot" })).is_err());
        assert!(validate_payload(&json!({ "aps": "alert" })).is_err());
        let body = "x".repeat(MAX_PAYLOAD_BYTES);
        assert!(validate_payload(&json!({ "aps": { "alert": { "body": body } } })).is_err());
    }

    #[test]
    fn only_the_address_the_trusted_proxy_appended_is_used() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.77, 203.0.113.9"),
        );
        let peer: SocketAddr = "10.0.0.1:443".parse().unwrap();
        assert_eq!(client_address(&headers, peer, false), peer.ip());
        assert_eq!(
            client_address(&headers, peer, true),
            "203.0.113.9".parse::<IpAddr>().unwrap()
        );
        headers.append("x-forwarded-for", HeaderValue::from_static("192.0.2.4"));
        assert_eq!(
            client_address(&headers, peer, true),
            "192.0.2.4".parse::<IpAddr>().unwrap()
        );
    }

    #[test]
    fn logs_only_a_short_token_prefix() {
        assert_eq!(token_prefix(&"ab".repeat(32)), "abababab…");
    }
}
