use std::fs;
use std::sync::Once;
use std::time::Duration;

use mango_protocol::push::PushEnvironment;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};

use crate::config::ApnsConfig;
use crate::jwt::{JwtError, JwtSigner};
use crate::store::RegisteredDevice;

const PRODUCTION_ENDPOINT: &str = "https://api.push.apple.com";
const SANDBOX_ENDPOINT: &str = "https://api.sandbox.push.apple.com";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

static RUSTLS_PROVIDER: Once = Once::new();

#[derive(Debug, thiserror::Error)]
pub enum ApnsInitError {
    #[error("cannot read APNs key {path}: {source}")]
    ReadKey {
        path: String,
        source: std::io::Error,
    },
    #[error(transparent)]
    Jwt(#[from] JwtError),
    #[error("invalid APNs topic header value: {0}")]
    InvalidTopic(String),
    #[error("cannot build APNs HTTP client: {0}")]
    Http(#[from] reqwest::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushType {
    Alert,
    Background,
}

impl PushType {
    pub(crate) const fn headers(self) -> (&'static str, &'static str) {
        match self {
            Self::Alert => ("alert", "10"),
            Self::Background => ("background", "5"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SendOutcome {
    Delivered,
    PruneToken { status: u16, reason: Option<String> },
    Rejected { status: u16, reason: Option<String> },
    TransportError(String),
}

#[derive(Deserialize)]
struct ApnsErrorBody {
    reason: Option<String>,
}

pub struct ApnsClient {
    http: Client,
    signer: JwtSigner,
    topic: HeaderValue,
    endpoint_override: Option<String>,
}

impl ApnsClient {
    pub fn new(config: &ApnsConfig) -> Result<Self, ApnsInitError> {
        let pem =
            fs::read_to_string(&config.key_path).map_err(|source| ApnsInitError::ReadKey {
                path: config.key_path.display().to_string(),
                source,
            })?;
        let signer = JwtSigner::from_pem(&pem, config.key_id.clone(), config.team_id.clone())?;
        let topic = HeaderValue::from_str(&config.topic)
            .map_err(|error| ApnsInitError::InvalidTopic(error.to_string()))?;

        Ok(Self {
            http: http_client()?,
            signer,
            topic,
            endpoint_override: config.endpoint.clone(),
        })
    }

    pub(crate) fn device_url(&self, device: &RegisteredDevice) -> String {
        let base = match self.endpoint_override.as_deref() {
            Some(endpoint) => endpoint.trim_end_matches('/'),
            None => match device.environment {
                PushEnvironment::Production => PRODUCTION_ENDPOINT,
                PushEnvironment::Sandbox => SANDBOX_ENDPOINT,
            },
        };
        format!("{base}/3/device/{}", device.token)
    }

    pub async fn send(
        &self,
        device: &RegisteredDevice,
        payload: &impl Serialize,
        push_type: PushType,
    ) -> SendOutcome {
        let token = match self.signer.token() {
            Ok(token) => token,
            Err(error) => return SendOutcome::TransportError(error.to_string()),
        };
        let auth = match HeaderValue::from_str(&format!("bearer {token}")) {
            Ok(value) => value,
            Err(error) => return SendOutcome::TransportError(error.to_string()),
        };

        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, auth);
        headers.insert(HeaderName::from_static("apns-topic"), self.topic.clone());
        let (kind, priority) = push_type.headers();
        headers.insert(
            HeaderName::from_static("apns-push-type"),
            HeaderValue::from_static(kind),
        );
        headers.insert(
            HeaderName::from_static("apns-priority"),
            HeaderValue::from_static(priority),
        );

        let response = match self
            .http
            .post(self.device_url(device))
            .headers(headers)
            .json(payload)
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => return SendOutcome::TransportError(error.to_string()),
        };

        let status = response.status();
        if status.is_success() {
            return SendOutcome::Delivered;
        }

        let body = response.text().await.unwrap_or_default();
        let reason = serde_json::from_str::<ApnsErrorBody>(&body)
            .ok()
            .and_then(|parsed| parsed.reason);

        if status == StatusCode::GONE
            || (status == StatusCode::BAD_REQUEST
                && matches!(reason.as_deref(), Some("BadDeviceToken" | "Unregistered")))
        {
            return SendOutcome::PruneToken {
                status: status.as_u16(),
                reason,
            };
        }

        SendOutcome::Rejected {
            status: status.as_u16(),
            reason,
        }
    }
}

pub(crate) fn http_client() -> Result<Client, reqwest::Error> {
    RUSTLS_PROVIDER.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
}
#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use ring::rand::SystemRandom;
    use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};

    use super::*;

    static NEXT_KEY: AtomicU64 = AtomicU64::new(0);

    fn write_ephemeral_key() -> PathBuf {
        let id = NEXT_KEY.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "mango-apns-url-test-{}-{id}.p8",
            std::process::id()
        ));
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let pem = format!(
            "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
            STANDARD.encode(pkcs8.as_ref())
        );
        std::fs::write(&path, pem).unwrap();
        path
    }

    #[test]
    fn background_pushes_use_the_background_type_and_low_priority() {
        assert_eq!(PushType::Alert.headers(), ("alert", "10"));
        assert_eq!(PushType::Background.headers(), ("background", "5"));
    }

    #[test]
    fn resolves_production_and_sandbox_apns_urls() {
        let key_path = write_ephemeral_key();
        let client = ApnsClient::new(&ApnsConfig {
            key_path: key_path.clone(),
            key_id: "KEY1234567".to_owned(),
            team_id: "TEAM765432".to_owned(),
            topic: "app.mango.ios".to_owned(),
            endpoint: None,
        })
        .unwrap();
        let token = "deadbeef".repeat(8);
        let prod = RegisteredDevice {
            token: token.clone(),
            environment: PushEnvironment::Production,
            device_name: None,
            updated_at_ms: 0,
        };
        let sandbox = RegisteredDevice {
            token: token.clone(),
            environment: PushEnvironment::Sandbox,
            device_name: None,
            updated_at_ms: 0,
        };
        assert_eq!(
            client.device_url(&prod),
            format!("https://api.push.apple.com/3/device/{token}")
        );
        assert_eq!(
            client.device_url(&sandbox),
            format!("https://api.sandbox.push.apple.com/3/device/{token}")
        );
        let _ = std::fs::remove_file(key_path);
    }
}
