use mango_protocol::push::PushEnvironment;
use reqwest::header::{AUTHORIZATION, HeaderValue, InvalidHeaderValue};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::apns::{PushType, SendOutcome, http_client};
use crate::config::RelayConfig;
use crate::store::RegisteredDevice;

pub const RELAY_PATH: &str = "/v1/push";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelayPush {
    pub token: String,
    pub environment: PushEnvironment,
    pub push_type: PushType,
    pub payload: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelayStatus {
    Delivered,
    InvalidToken,
    Rejected,
    Failed,
    Unauthorized,
    RateLimited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayReply {
    pub status: RelayStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum RelayInitError {
    #[error("invalid push relay token: {0}")]
    Token(#[from] InvalidHeaderValue),
    #[error("cannot build the push relay HTTP client: {0}")]
    Http(#[from] reqwest::Error),
}

pub(crate) struct RelayClient {
    http: Client,
    endpoint: String,
    auth: Option<HeaderValue>,
}

impl RelayClient {
    pub(crate) fn new(config: &RelayConfig) -> Result<Self, RelayInitError> {
        let auth = match config.token.as_deref() {
            Some(token) => {
                let mut value = HeaderValue::from_str(&format!("Bearer {token}"))?;
                value.set_sensitive(true);
                Some(value)
            }
            None => None,
        };
        Ok(Self {
            http: http_client()?,
            endpoint: format!("{}{RELAY_PATH}", config.url),
            auth,
        })
    }

    pub(crate) async fn send(
        &self,
        device: &RegisteredDevice,
        payload: &impl Serialize,
        push_type: PushType,
    ) -> SendOutcome {
        let payload = match serde_json::to_value(payload) {
            Ok(payload) => payload,
            Err(error) => return SendOutcome::TransportError(error.to_string()),
        };
        let push = RelayPush {
            token: device.token.clone(),
            environment: device.environment,
            push_type,
            payload,
        };
        let mut request = self.http.post(&self.endpoint).json(&push);
        if let Some(auth) = &self.auth {
            request = request.header(AUTHORIZATION, auth.clone());
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => return SendOutcome::TransportError(error.to_string()),
        };
        let status = response.status();
        if status.is_success() {
            return SendOutcome::Delivered;
        }
        let reply = response.json::<RelayReply>().await.ok();
        let invalid_token = reply
            .as_ref()
            .is_some_and(|reply| reply.status == RelayStatus::InvalidToken);
        let reason = reply.and_then(|reply| reply.reason);
        if status == StatusCode::GONE && invalid_token {
            SendOutcome::PruneToken {
                status: status.as_u16(),
                reason,
            }
        } else {
            SendOutcome::Rejected {
                status: status.as_u16(),
                reason,
            }
        }
    }
}
