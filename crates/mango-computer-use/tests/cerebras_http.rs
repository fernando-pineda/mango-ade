use std::time::Duration;

use mango_computer_use::cerebras::{CerebrasClient, CerebrasConfig, PlanRequest};
use mango_computer_use::driver::AxSnapshot;
use mango_computer_use::geometry::{CoordinateSpace, DisplayGeometry, Mapper};
use mango_computer_use::{Frame, Mode, Planner, PlannerError};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

async fn read_request(stream: &mut TcpStream) -> Option<(String, Value)> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&buffer).into_owned();
        if let Some(split) = text.find("\r\n\r\n") {
            let head = text[..split].to_owned();
            let length = head
                .lines()
                .find_map(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                })
                .unwrap_or(0);
            if buffer.len() >= split + 4 + length {
                let body = serde_json::from_slice(&buffer[split + 4..split + 4 + length])
                    .unwrap_or(Value::Null);
                return Some((head, body));
            }
        }
    }
}

async fn respond(stream: &mut TcpStream, body: &str) {
    let response = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await.unwrap();
}

fn request() -> PlanRequest {
    PlanRequest {
        goal: "click save".into(),
        finalized: true,
        mode: Mode::Act,
        frame: Some(Frame::solid(1, 64, 36, [1, 2, 3])),
        snapshot: AxSnapshot::default(),
        mapper: Mapper {
            display: DisplayGeometry::default(),
            frame_width: 64,
            frame_height: 36,
            space: CoordinateSpace::Normalized,
        },
        history: Vec::new(),
        previous: Vec::new(),
        instructions: String::new(),
        escalate: false,
        images: true,
        step: 1,
        failure: None,
    }
}

#[tokio::test]
async fn plan_posts_one_keep_alive_request_with_bearer_auth() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (seen, mut requests) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        while let Some(request) = read_request(&mut stream).await {
            seen.send(request).unwrap();
            respond(
                &mut stream,
                r#"{"choices":[{"message":{"content":"{\"actions\":[{\"type\":\"click\",\"x\":500,\"y\":472}]}","reasoning":"Save sits at the bottom right."}}],"usage":{"completion_tokens":12},"time_info":{"total_time":0.041,"completion_time":0.01}}"#,
            )
            .await;
        }
    });
    let client = CerebrasClient::new(
        CerebrasConfig {
            base_url: format!("http://{address}/v1"),
            ..CerebrasConfig::default()
        },
        "csk-test".into(),
    )
    .unwrap();
    for _ in 0..2 {
        let outcome = client.plan(&request()).await.unwrap();
        assert_eq!(outcome.reply.actions.len(), 1);
        assert_eq!(outcome.server_ms, Some(41.0));
        assert_eq!(
            outcome.reasoning.as_deref(),
            Some("Save sits at the bottom right.")
        );
    }
    let (head, body) = requests.recv().await.unwrap();
    assert!(head.starts_with("POST /v1/chat/completions"));
    assert!(
        head.to_ascii_lowercase()
            .contains("authorization: bearer csk-test")
    );
    assert_eq!(body["reasoning_effort"], "high");
    assert_eq!(body["model"], "qwen-3.8-27b");
    assert!(
        requests.recv().await.is_some(),
        "second call reused the same connection"
    );
}

#[tokio::test]
async fn dropping_the_plan_future_closes_the_http_request() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (closed, mut closed_rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_request(&mut stream).await.unwrap();
        let mut probe = [0u8; 1];
        let read = stream.read(&mut probe).await.unwrap_or(0);
        closed.send(read).unwrap();
    });
    let client = CerebrasClient::new(
        CerebrasConfig {
            base_url: format!("http://{address}/v1"),
            ..CerebrasConfig::default()
        },
        "csk-test".into(),
    )
    .unwrap();
    let cancel = tokio_util::sync::CancellationToken::new();
    let trigger = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        trigger.cancel();
    });
    let pending = request();
    let outcome = tokio::select! {
        () = cancel.cancelled() => None,
        outcome = client.plan(&pending) => Some(outcome),
    };
    assert!(outcome.is_none());
    let read = tokio::time::timeout(Duration::from_secs(5), closed_rx.recv())
        .await
        .expect("server saw the connection close")
        .unwrap();
    assert_eq!(read, 0);
}

#[tokio::test]
async fn http_errors_surface_status_without_the_key() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_request(&mut stream).await.unwrap();
        let body = r#"{"message":"Wrong API Key"}"#;
        let response = format!(
            "HTTP/1.1 401 Unauthorized\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).await.unwrap();
    });
    let client = CerebrasClient::new(
        CerebrasConfig {
            base_url: format!("http://{address}/v1"),
            ..CerebrasConfig::default()
        },
        "csk-test".into(),
    )
    .unwrap();
    let error = client.plan(&request()).await.unwrap_err();
    assert!(matches!(error, PlannerError::Http { status: 401, .. }));
    assert!(!error.to_string().contains("csk-test"));
}

async fn reject(stream: &mut TcpStream, body: &str) {
    let response = format!(
        "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await.unwrap();
}

#[tokio::test]
async fn text_only_models_are_retried_and_then_planned_without_images() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (seen, mut requests) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        while let Some((_, body)) = read_request(&mut stream).await {
            let has_image = body["messages"][1]["content"].is_array();
            seen.send(has_image).unwrap();
            if has_image {
                reject(
                    &mut stream,
                    r#"{"message":"Content type 'image_url' is not supported by selected model."}"#,
                )
                .await;
            } else {
                respond(
                    &mut stream,
                    r#"{"choices":[{"message":{"content":"{\"actions\":[{\"type\":\"hotkey\",\"keys\":[\"cmd\",\"f\"]}]}"}}]}"#,
                )
                .await;
            }
        }
    });
    let client = CerebrasClient::new(
        CerebrasConfig {
            base_url: format!("http://{address}/v1"),
            ..CerebrasConfig::default()
        },
        "csk-test".into(),
    )
    .unwrap();
    for _ in 0..2 {
        let outcome = client.plan(&request()).await.unwrap();
        assert_eq!(outcome.reply.actions.len(), 1);
    }
    let mut sent = Vec::new();
    while let Ok(has_image) = requests.try_recv() {
        sent.push(has_image);
    }
    assert_eq!(sent, vec![true, false, false]);
}
