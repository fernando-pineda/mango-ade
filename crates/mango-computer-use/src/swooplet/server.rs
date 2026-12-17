use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use super::model::LlamaClient;

const START_TIMEOUT: Duration = Duration::from_secs(120);
const START_POLL: Duration = Duration::from_millis(250);
const STOP_GRACE: Duration = Duration::from_secs(3);
const SERVER_FLAGS: &[&str] = &[
    "-c",
    "4096",
    "-np",
    "1",
    "-ngl",
    "99",
    "-b",
    "1024",
    "-ub",
    "1024",
    "--cache-ram",
    "0",
    "--image-max-tokens",
    "600",
    "--no-webui",
    "--host",
    "127.0.0.1",
];
const LEASH: &str = "exec 3<&0; \"$@\" </dev/null 3<&- & model=$!; (read -r _ <&3; kill \"$model\") 2>/dev/null & leash=$!; exec 3<&-; wait \"$model\"; kill \"$leash\" 2>/dev/null";

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ServerError {
    #[error("the local model did not start: {0}")]
    Start(String),
    #[error("the local model stopped while it was loading")]
    Exited,
    #[error("the local model took too long to load")]
    Slow,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelFiles {
    pub server: PathBuf,
    pub model: PathBuf,
    pub projector: PathBuf,
}

fn secret() -> Result<String, ServerError> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| ServerError::Start(error.to_string()))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn free_port() -> Result<u16, ServerError> {
    std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|error| ServerError::Start(error.to_string()))
}

#[derive(Debug)]
pub struct LlamaServer {
    child: Mutex<Child>,
    client: Arc<LlamaClient>,
    files: ModelFiles,
}

impl LlamaServer {
    pub async fn start(files: &ModelFiles) -> Result<Self, ServerError> {
        let port = free_port()?;
        let key = secret()?;
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", LEASH, "mango-swooplet"])
            .arg(&files.server)
            .arg("-m")
            .arg(&files.model)
            .arg("--mmproj")
            .arg(&files.projector)
            .args(SERVER_FLAGS)
            .args(["--port", &port.to_string()])
            .env("LLAMA_API_KEY", &key)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = command
            .spawn()
            .map_err(|error| ServerError::Start(error.to_string()))?;
        let client = LlamaClient::new(&format!("http://127.0.0.1:{port}"), Some(key))
            .map_err(|error| ServerError::Start(error.to_string()))?;
        let started = tokio::time::Instant::now();
        while !client.ready().await {
            if !matches!(child.try_wait(), Ok(None)) {
                return Err(ServerError::Exited);
            }
            if started.elapsed() > START_TIMEOUT {
                return Err(ServerError::Slow);
            }
            tokio::time::sleep(START_POLL).await;
        }
        Ok(Self {
            child: Mutex::new(child),
            client: Arc::new(client),
            files: files.clone(),
        })
    }

    pub fn client(&self) -> Arc<LlamaClient> {
        self.client.clone()
    }

    pub fn files(&self) -> &ModelFiles {
        &self.files
    }

    pub async fn running(&self) -> bool {
        matches!(self.child.lock().await.try_wait(), Ok(None))
    }

    pub async fn stop(&self) {
        let mut child = self.child.lock().await;
        drop(child.stdin.take());
        if tokio::time::timeout(STOP_GRACE, child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_server_that_exits_while_loading_is_reported() {
        let files = ModelFiles {
            server: PathBuf::from("/usr/bin/false"),
            model: PathBuf::from("model.gguf"),
            projector: PathBuf::from("mmproj.gguf"),
        };
        assert_eq!(
            LlamaServer::start(&files).await.unwrap_err(),
            ServerError::Exited
        );
    }

    #[test]
    fn every_server_gets_its_own_key() {
        let (first, second) = (secret().unwrap(), secret().unwrap());
        assert_eq!(first.len(), 32);
        assert_ne!(first, second);
    }
}
