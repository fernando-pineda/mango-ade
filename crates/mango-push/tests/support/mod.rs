#![allow(dead_code)]

use std::collections::HashMap;
use std::fs::{self, DirBuilder};
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_push::PushService;
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use ring::rand::SystemRandom;
use ring::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair,
    UnparsedPublicKey,
};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(label: &str) -> Self {
        let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("mango-push-it-{label}-{}-{id}", std::process::id()));
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&path)
            .unwrap();
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct NoTailscale;

impl IdentitySource for NoTailscale {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("Stopped".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[derive(Debug, Clone)]
pub struct RecordedRequest {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub body: Value,
}

#[derive(Clone)]
pub struct MockReply {
    status: u16,
    reason_phrase: &'static str,
    body: String,
}

impl MockReply {
    pub fn ok() -> Self {
        Self {
            status: 200,
            reason_phrase: "OK",
            body: String::new(),
        }
    }

    pub fn error(status: u16, reason_phrase: &'static str, apns_reason: &str) -> Self {
        Self {
            status,
            reason_phrase,
            body: format!(r#"{{"reason":"{apns_reason}"}}"#),
        }
    }
}

pub struct MockApnsServer {
    addr: SocketAddr,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    next_reply: Arc<Mutex<MockReply>>,
    handle: JoinHandle<()>,
}

impl MockApnsServer {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let next_reply = Arc::new(Mutex::new(MockReply::ok()));
        let reqs_clone = requests.clone();
        let reply_clone = next_reply.clone();

        let handle = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let reqs = reqs_clone.clone();
                let reply_slot = reply_clone.clone();
                tokio::spawn(async move {
                    if let Some(req) = read_http_request(&mut stream).await {
                        reqs.lock().unwrap().push(req);
                        let reply = reply_slot.lock().unwrap().clone();
                        let response = format!(
                            "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            reply.status,
                            reply.reason_phrase,
                            reply.body.len(),
                            reply.body
                        );
                        let _ = stream.write_all(response.as_bytes()).await;
                        let _ = stream.shutdown().await;
                    }
                });
            }
        });

        Self {
            addr,
            requests,
            next_reply,
            handle,
        }
    }

    pub fn endpoint(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn set_reply(&self, reply: MockReply) {
        *self.next_reply.lock().unwrap() = reply;
    }

    pub fn take_requests(&self) -> Vec<RecordedRequest> {
        std::mem::take(&mut *self.requests.lock().unwrap())
    }
}

impl Drop for MockApnsServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Option<RecordedRequest> {
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
    };

    let head = std::str::from_utf8(&buf[..header_end]).ok()?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next()?;
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next()?.to_owned();
    let path = req_parts.next()?.to_owned();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let body_start = header_end + 4;
    while buf.len() - body_start < content_length {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body_bytes = &buf[body_start..body_start + content_length];
    let body = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);

    Some(RecordedRequest {
        method,
        path,
        headers,
        body,
    })
}

pub fn write_test_p8(dir: &Path) -> (PathBuf, Vec<u8>) {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
    let key_pair =
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
    let pem = format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
        STANDARD.encode(pkcs8.as_ref())
    );
    let path = dir.join("AuthKey_TESTKEY123.p8");
    fs::write(&path, pem).unwrap();
    (path, key_pair.public_key().as_ref().to_vec())
}

pub fn verify_bearer_jwt(
    header_value: &str,
    public_key: &[u8],
    expected_kid: &str,
    expected_iss: &str,
) {
    let jwt = header_value
        .strip_prefix("bearer ")
        .expect("authorization header must start with 'bearer '");
    let parts: Vec<&str> = jwt.split('.').collect();
    assert_eq!(parts.len(), 3);
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
    assert_eq!(header["alg"], "ES256");
    assert_eq!(header["kid"], expected_kid);
    assert_eq!(claims["iss"], expected_iss);
    assert!(claims["iat"].as_u64().unwrap() > 0);
    let sig = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
    let input = format!("{}.{}", parts[0], parts[1]);
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, public_key)
        .verify(input.as_bytes(), &sig)
        .expect("APNs bearer JWT must verify");
}

pub async fn start_daemon(
    dir: &Path,
    service: PushService,
) -> (Client, oneshot::Sender<()>, JoinHandle<()>) {
    let socket = dir.join("daemon.sock");
    let services = Services::new().with(service).unwrap();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let config = DaemonConfig {
        socket: socket.clone(),
        quic_port: None,
    };
    let task = tokio::spawn(async move {
        let _ = serve_until(config, NoTailscale, services, async {
            let _ = stop_rx.await;
        })
        .await;
    });
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let client = Client::connect_unix(&socket).await.unwrap();
    (client, stop_tx, task)
}
