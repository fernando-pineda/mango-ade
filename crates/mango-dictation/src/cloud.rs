use std::time::Duration;

use reqwest::multipart::{Form, Part};
use serde::Deserialize;

use crate::DictationError;
use crate::audio::{TARGET_SAMPLE_RATE, encode_wav_pcm16};
use crate::config::CloudProviderConfig;

#[derive(Debug, Deserialize)]
struct TranscriptionResponse {
    text: String,
}

#[derive(Debug, Deserialize)]
struct ApiErrorEnvelope {
    error: Option<ApiErrorDetail>,
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiErrorDetail {
    message: Option<String>,
}

pub async fn transcribe_cloud(
    config: &CloudProviderConfig,
    wav_bytes: Vec<u8>,
) -> Result<String, DictationError> {
    let url = config.transcriptions_url()?;
    let api_key = config.api_key.trim();
    if api_key.is_empty() {
        return Err(DictationError::InvalidConfig(
            "Cloud API key is required".to_owned(),
        ));
    }

    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("mango-dictation")
        .build()
        .map_err(|e| DictationError::Network(e.to_string()))?;

    let file_part = Part::bytes(wav_bytes)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| DictationError::Network(e.to_string()))?;

    let mut form = Form::new()
        .text("model", config.effective_model())
        .text("response_format", "json")
        .part("file", file_part);

    if let Some(language) = config
        .language
        .as_deref()
        .map(str::trim)
        .filter(|lang| !lang.is_empty() && !lang.eq_ignore_ascii_case("auto"))
    {
        form = form.text("language", language.to_owned());
    }

    let response = client
        .post(&url)
        .bearer_auth(api_key)
        .multipart(form)
        .send()
        .await
        .map_err(|e| DictationError::Network(e.to_string()))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| DictationError::Network(e.to_string()))?;

    if !status.is_success() {
        let message = extract_error_message(&body)
            .unwrap_or_else(|| format!("Provider returned HTTP {}", status.as_u16()));
        return Err(DictationError::Transcription(message));
    }

    if let Ok(parsed) = serde_json::from_str::<TranscriptionResponse>(&body) {
        return Ok(parsed.text.trim().to_owned());
    }

    Ok(body.trim().to_owned())
}

pub async fn test_cloud_connection(config: &CloudProviderConfig) -> Result<String, DictationError> {
    let silence = vec![0.0_f32; (TARGET_SAMPLE_RATE / 4) as usize];
    let wav = encode_wav_pcm16(&silence, TARGET_SAMPLE_RATE);
    let _ = transcribe_cloud(config, wav).await?;
    Ok(format!(
        "Connected to {} ({})",
        config.effective_base_url(),
        config.effective_model()
    ))
}

fn extract_error_message(body: &str) -> Option<String> {
    let parsed: ApiErrorEnvelope = serde_json::from_str(body).ok()?;
    parsed
        .error
        .and_then(|err| err.message)
        .or(parsed.message)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::config::CloudProvider;

    async fn spawn_mock_stt_server(
        status: &'static str,
        response_body: &'static str,
    ) -> (String, Arc<Mutex<String>>, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(String::new()));
        let captured_clone = captured.clone();

        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let mut content_length: Option<usize> = None;
            let mut header_end: Option<usize> = None;

            loop {
                let n = socket.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&chunk[..n]);
                if header_end.is_none()
                    && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                {
                    header_end = Some(pos + 4);
                    let headers = String::from_utf8_lossy(&raw[..pos]);
                    for line in headers.lines() {
                        if let Some((k, v)) = line.split_once(':')
                            && k.eq_ignore_ascii_case("content-length")
                        {
                            content_length = v.trim().parse().ok();
                        }
                    }
                }
                if let (Some(end), Some(len)) = (header_end, content_length)
                    && raw.len() >= end + len
                {
                    break;
                }
            }

            *captured_clone.lock().unwrap() = String::from_utf8_lossy(&raw).into_owned();

            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            let _ = socket.write_all(resp.as_bytes()).await;
        });

        (format!("http://{addr}/v1"), captured, handle)
    }

    #[tokio::test]
    async fn uploads_multipart_wav_with_auth_and_language() {
        let (base_url, captured, server) =
            spawn_mock_stt_server("200 OK", r#"{"text":"Hola mundo"}"#).await;

        let config = CloudProviderConfig {
            provider: CloudProvider::Custom,
            model: "whisper-large-v3-turbo".to_owned(),
            base_url,
            api_key: "test-secret-token".to_owned(),
            language: Some("es".to_owned()),
        };

        let wav = encode_wav_pcm16(&[0.0, 0.2, -0.2], TARGET_SAMPLE_RATE);
        let text = transcribe_cloud(&config, wav).await.unwrap();
        assert_eq!(text, "Hola mundo");

        let req = captured.lock().unwrap().clone();
        assert!(req.starts_with("POST /v1/audio/transcriptions HTTP/1.1"));
        assert!(
            req.to_lowercase()
                .contains("authorization: bearer test-secret-token")
        );
        assert!(req.contains("name=\"model\""));
        assert!(req.contains("whisper-large-v3-turbo"));
        assert!(req.contains("name=\"language\""));
        assert!(req.contains("\r\n\r\nes\r\n"));
        assert!(req.contains("filename=\"audio.wav\""));
        assert!(req.contains("RIFF"));

        server.abort();
    }

    #[tokio::test]
    async fn omits_language_when_auto_detect() {
        let (base_url, captured, server) =
            spawn_mock_stt_server("200 OK", r#"{"text":"Hello world"}"#).await;

        let config = CloudProviderConfig {
            provider: CloudProvider::Custom,
            model: "gpt-4o-mini-transcribe".to_owned(),
            base_url,
            api_key: "sk-123".to_owned(),
            language: None,
        };

        let wav = encode_wav_pcm16(&[0.0; 16], TARGET_SAMPLE_RATE);
        let text = transcribe_cloud(&config, wav).await.unwrap();
        assert_eq!(text, "Hello world");

        let req = captured.lock().unwrap().clone();
        assert!(!req.contains("name=\"language\""));
        server.abort();
    }

    #[tokio::test]
    async fn extracts_json_error_message_on_failure() {
        let (base_url, _, server) = spawn_mock_stt_server(
            "401 Unauthorized",
            r#"{"error":{"message":"Invalid API key"}}"#,
        )
        .await;

        let config = CloudProviderConfig {
            provider: CloudProvider::Custom,
            model: "whisper-1".to_owned(),
            base_url,
            api_key: "bad-key".to_owned(),
            language: None,
        };

        let err = test_cloud_connection(&config).await.unwrap_err();
        assert_eq!(err.to_string(), "Transcription failed: Invalid API key");
        server.abort();
    }
}
