use std::time::Duration;

use serde_json::{Value, json};

use super::model::{Generated, Lane, LocalModel, ModelError, Question};

const TIMEOUT: Duration = Duration::from_secs(120);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug)]
pub struct LlamaClient {
    http: reqwest::Client,
    base_url: String,
    key: Option<String>,
}

fn unreachable(error: reqwest::Error) -> ModelError {
    ModelError::Unreachable(error.without_url().to_string())
}

fn messages(system: &str, user: &str) -> Value {
    json!([
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ])
}

fn slot(lane: Lane) -> u32 {
    match lane {
        Lane::Orders => 0,
        Lane::Screens => 1,
    }
}

fn count(value: &Value) -> u32 {
    value
        .as_u64()
        .and_then(|count| u32::try_from(count).ok())
        .unwrap_or(0)
}

pub fn generated(value: &Value) -> Result<Generated, ModelError> {
    let message = value["choices"][0]["message"]
        .as_object()
        .ok_or_else(|| ModelError::Malformed("no message".to_owned()))?;
    let text = message
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let timings = &value["timings"];
    Ok(Generated {
        text: text.trim().to_owned(),
        tokens: count(&value["usage"]["completion_tokens"]),
        tokens_per_sec: timings["predicted_per_second"].as_f64(),
        server_ms: timings["prompt_ms"]
            .as_f64()
            .zip(timings["predicted_ms"].as_f64())
            .map(|(prompt, predicted)| prompt + predicted),
        read: count(&timings["prompt_n"]),
        reused: count(&timings["cache_n"]),
    })
}

pub fn opening<'a>(rendered: &'a str, user: &str) -> &'a str {
    if user.is_empty() {
        return rendered;
    }
    rendered
        .rfind(user)
        .map_or(rendered, |at| &rendered[..at + user.len()])
}

impl LlamaClient {
    pub fn new(base_url: &str, key: Option<String>) -> Result<Self, ModelError> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .tcp_nodelay(true)
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(TIMEOUT)
            .build()
            .map_err(|error| ModelError::Unreachable(error.to_string()))?;
        Ok(Self {
            http,
            base_url: base_url.trim_end_matches('/').to_owned(),
            key,
        })
    }

    fn authorized(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.key {
            Some(key) => request.bearer_auth(key),
            None => request,
        }
    }

    pub async fn ready(&self) -> bool {
        self.authorized(self.http.get(format!("{}/health", self.base_url)))
            .timeout(HEALTH_TIMEOUT)
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
    }

    async fn post(&self, path: &str, body: &Value) -> Result<Value, ModelError> {
        let response = self
            .authorized(self.http.post(format!("{}{path}", self.base_url)))
            .json(body)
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
        serde_json::from_str(&text).map_err(|error| ModelError::Malformed(error.to_string()))
    }
}

#[async_trait::async_trait]
impl LocalModel for LlamaClient {
    async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
        let body = json!({
            "messages": messages(&question.system, &question.user),
            "temperature": 0,
            "max_tokens": question.max_tokens,
            "cache_prompt": true,
            "id_slot": slot(question.lane),
            "chat_template_kwargs": {"enable_thinking": false},
        });
        generated(&self.post("/v1/chat/completions", &body).await?)
    }

    async fn warm(&self, lane: Lane, system: &str, user: &str) -> Result<(), ModelError> {
        let template = json!({
            "messages": messages(system, user),
            "chat_template_kwargs": {"enable_thinking": false},
        });
        let rendered = self.post("/apply-template", &template).await?;
        let prompt = rendered["prompt"]
            .as_str()
            .ok_or_else(|| ModelError::Malformed("no prompt".to_owned()))?;
        let body = json!({
            "prompt": opening(prompt, user),
            "n_predict": 0,
            "temperature": 0,
            "cache_prompt": true,
            "id_slot": slot(lane),
        });
        self.post("/completion", &body).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_carry_the_text_and_the_server_timing() {
        let value = json!({
            "choices": [{"message": {"role": "assistant", "content": " click 9\n"}}],
            "usage": {"completion_tokens": 4, "prompt_tokens": 1200},
            "timings": {"prompt_n": 18, "cache_n": 1182, "prompt_ms": 30.0, "predicted_ms": 90.0, "predicted_per_second": 44.4}
        });
        assert_eq!(
            generated(&value).unwrap(),
            Generated {
                text: "click 9".into(),
                tokens: 4,
                tokens_per_sec: Some(44.4),
                server_ms: Some(120.0),
                read: 18,
                reused: 1182,
            }
        );
        let silent = json!({"choices": [{"message": {"role": "assistant", "content": null}}]});
        assert_eq!(generated(&silent).unwrap(), Generated::default());
        assert!(generated(&json!({"error": "busy"})).is_err());
    }

    #[test]
    fn a_warm_up_ends_where_the_words_of_the_person_end() {
        let rendered = "<|im_start|>system\nRules<|im_end|>\n<|im_start|>user\nApp: Notes\nScreen:\n1 button Save<|im_end|>\n<|im_start|>assistant\n";
        assert_eq!(
            opening(rendered, "App: Notes\nScreen:\n1 button Save"),
            "<|im_start|>system\nRules<|im_end|>\n<|im_start|>user\nApp: Notes\nScreen:\n1 button Save"
        );
        assert_eq!(opening(rendered, ""), rendered);
        assert_eq!(opening(rendered, "not there"), rendered);
    }
}
