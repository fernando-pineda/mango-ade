use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use super::prompt::{Piece, Prompt};

const DEFAULT_MARKER: &str = "<__media__>";
const TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ModelError {
    #[error("the local model is not reachable: {0}")]
    Unreachable(String),
    #[error("the local model answered {status}: {body}")]
    Status { status: u16, body: String },
    #[error("the local model answer could not be read: {0}")]
    Malformed(String),
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Generated {
    pub text: String,
    pub tokens: u32,
    pub tokens_per_sec: Option<f64>,
    pub server_ms: Option<f64>,
}

#[async_trait::async_trait]
pub trait LocalModel: Send + Sync + 'static {
    async fn complete(&self, prompt: &Prompt, max_tokens: u32) -> Result<Generated, ModelError>;
}

#[derive(Debug)]
pub struct LlamaClient {
    http: reqwest::Client,
    base_url: String,
    key: Option<String>,
    marker: OnceCell<String>,
}

fn unreachable(error: reqwest::Error) -> ModelError {
    ModelError::Unreachable(error.without_url().to_string())
}

impl LlamaClient {
    pub fn new(base_url: &str, key: Option<String>) -> Result<Self, ModelError> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .tcp_nodelay(true)
            .connect_timeout(Duration::from_secs(2))
            .timeout(TIMEOUT)
            .build()
            .map_err(|error| ModelError::Unreachable(error.to_string()))?;
        Ok(Self {
            http,
            base_url: base_url.trim_end_matches('/').to_owned(),
            key,
            marker: OnceCell::new(),
        })
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.authorized(self.http.get(format!("{}{path}", self.base_url)))
    }

    fn authorized(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.key {
            Some(key) => request.bearer_auth(key),
            None => request,
        }
    }

    pub async fn ready(&self) -> bool {
        self.get("/health")
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
    }

    async fn marker(&self) -> &str {
        self.marker
            .get_or_init(|| async {
                let props = match self.get("/props").send().await {
                    Ok(response) => response.json::<Value>().await.ok(),
                    Err(_) => None,
                };
                props
                    .and_then(|props| props["media_marker"].as_str().map(str::to_owned))
                    .filter(|marker| !marker.is_empty())
                    .unwrap_or_else(|| DEFAULT_MARKER.to_owned())
            })
            .await
    }

    async fn body(&self, prompt: &Prompt, max_tokens: u32) -> Value {
        let mut text = String::new();
        let mut media = Vec::new();
        for piece in &prompt.0 {
            match piece {
                Piece::Text(part) => text.push_str(part),
                Piece::Media(bytes) => {
                    text.push_str(self.marker().await);
                    media.push(base64::engine::general_purpose::STANDARD.encode(bytes));
                }
            }
        }
        let prompt = if media.is_empty() {
            Value::String(text)
        } else {
            json!({"prompt_string": text, "multimodal_data": media})
        };
        json!({
            "prompt": prompt,
            "temperature": 0,
            "n_predict": max_tokens,
            "cache_prompt": true,
        })
    }
}

pub fn generated(value: &Value) -> Result<Generated, ModelError> {
    let text = value["content"]
        .as_str()
        .ok_or_else(|| ModelError::Malformed("no content".to_owned()))?;
    let timings = &value["timings"];
    Ok(Generated {
        text: text.trim().to_owned(),
        tokens: value["tokens_predicted"]
            .as_u64()
            .and_then(|tokens| u32::try_from(tokens).ok())
            .unwrap_or(0),
        tokens_per_sec: timings["predicted_per_second"].as_f64(),
        server_ms: timings["prompt_ms"]
            .as_f64()
            .zip(timings["predicted_ms"].as_f64())
            .map(|(prompt, predicted)| prompt + predicted),
    })
}

#[async_trait::async_trait]
impl LocalModel for LlamaClient {
    async fn complete(&self, prompt: &Prompt, max_tokens: u32) -> Result<Generated, ModelError> {
        let body = self.body(prompt, max_tokens).await;
        let response = self
            .authorized(self.http.post(format!("{}/completion", self.base_url)))
            .json(&body)
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status();
        let text = response.text().await.map_err(unreachable)?;
        if !status.is_success() {
            return Err(ModelError::Status {
                status: status.as_u16(),
                body: text.chars().take(300).collect(),
            });
        }
        let value: Value = serde_json::from_str(&text)
            .map_err(|error| ModelError::Malformed(error.to_string()))?;
        generated(&value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_carry_the_text_and_the_server_timing() {
        let value = json!({
            "content": " click 009\n",
            "tokens_predicted": 4,
            "timings": {"prompt_ms": 30.0, "predicted_ms": 90.0, "predicted_per_second": 44.4}
        });
        assert_eq!(
            generated(&value).unwrap(),
            Generated {
                text: "click 009".into(),
                tokens: 4,
                tokens_per_sec: Some(44.4),
                server_ms: Some(120.0),
            }
        );
        assert!(generated(&json!({"error": "busy"})).is_err());
    }
}
