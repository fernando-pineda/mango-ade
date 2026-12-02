use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::DictationError;
use crate::config::LocalModelId;

pub const PARAKEET_HF_BASE_URL: &str =
    "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/main";

#[derive(Debug, Clone, Copy)]
pub struct ModelFileSpec {
    pub filename: &'static str,
    pub approx_bytes: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct ModelSpec {
    pub id: LocalModelId,
    pub dir_name: &'static str,
    pub display_name: &'static str,
    pub base_url: &'static str,
    pub files: &'static [ModelFileSpec],
}

const PARAKEET_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        filename: "encoder-model.int8.onnx",
        approx_bytes: 652_000_000,
    },
    ModelFileSpec {
        filename: "decoder_joint-model.int8.onnx",
        approx_bytes: 18_200_000,
    },
    ModelFileSpec {
        filename: "nemo128.onnx",
        approx_bytes: 140_000,
    },
    ModelFileSpec {
        filename: "vocab.txt",
        approx_bytes: 94_000,
    },
];

pub const fn model_spec(id: LocalModelId) -> ModelSpec {
    match id {
        LocalModelId::ParakeetTdtV3Int8 => ModelSpec {
            id,
            dir_name: "parakeet-tdt-0.6b-v3-int8",
            display_name: "Parakeet TDT 0.6B v3 (INT8)",
            base_url: PARAKEET_HF_BASE_URL,
            files: PARAKEET_FILES,
        },
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub model_id: LocalModelId,
    pub state: DownloadState,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f32,
    pub current_file: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadState {
    Downloading,
    Completed,
    Cancelled,
    Error,
}

pub fn model_dir(models_root: &Path, id: LocalModelId) -> PathBuf {
    models_root.join(model_spec(id).dir_name)
}

pub fn is_model_downloaded(models_root: &Path, id: LocalModelId) -> bool {
    let dir = model_dir(models_root, id);
    model_spec(id).files.iter().all(|f| {
        let p = dir.join(f.filename);
        fs::metadata(&p).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
    })
}

pub fn model_disk_size(models_root: &Path, id: LocalModelId) -> u64 {
    let dir = model_dir(models_root, id);
    model_spec(id)
        .files
        .iter()
        .filter_map(|f| fs::metadata(dir.join(f.filename)).ok())
        .map(|meta| meta.len())
        .sum()
}

pub fn delete_model(models_root: &Path, id: LocalModelId) -> Result<(), DictationError> {
    let dir = model_dir(models_root, id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|source| DictationError::Io { path: dir, source })?;
    }
    Ok(())
}

pub async fn download_model<F>(
    models_root: &Path,
    id: LocalModelId,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<PathBuf, DictationError>
where
    F: Fn(DownloadProgress) + Send + Sync,
{
    let spec = model_spec(id);
    download_model_from_url(models_root, spec, spec.base_url, cancel, on_progress).await
}

pub(crate) async fn download_model_from_url<F>(
    models_root: &Path,
    spec: ModelSpec,
    base_url: &str,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<PathBuf, DictationError>
where
    F: Fn(DownloadProgress) + Send + Sync,
{
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .user_agent("mango-dictation")
        .build()
        .map_err(|e| DictationError::Network(e.to_string()))?;

    let dir = models_root.join(spec.dir_name);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|source| DictationError::Io {
            path: dir.clone(),
            source,
        })?;

    let approx_total: u64 = spec.files.iter().map(|f| f.approx_bytes).sum();
    let mut completed_bytes: u64 = 0;
    let mut total_bytes: u64 = approx_total;

    for file_spec in spec.files {
        if cancel.load(Ordering::Relaxed) {
            on_progress(DownloadProgress {
                model_id: spec.id,
                state: DownloadState::Cancelled,
                downloaded_bytes: completed_bytes,
                total_bytes,
                percent: compute_percent(completed_bytes, total_bytes),
                current_file: Some(file_spec.filename.to_owned()),
                error: None,
            });
            return Err(DictationError::Cancelled);
        }

        let final_path = dir.join(file_spec.filename);
        if let Ok(meta) = tokio::fs::metadata(&final_path).await
            && meta.is_file()
            && meta.len() > 0
        {
            completed_bytes = completed_bytes.saturating_add(meta.len());
            total_bytes = total_bytes
                .saturating_sub(file_spec.approx_bytes)
                .saturating_add(meta.len());
            continue;
        }

        let url = format!("{}/{}", base_url.trim_end_matches('/'), file_spec.filename);
        let response = client.get(&url).send().await.map_err(|e| {
            DictationError::Network(format!("Download failed for {}: {e}", file_spec.filename))
        })?;

        if !response.status().is_success() {
            return Err(DictationError::Network(format!(
                "Download returned HTTP {} for {}",
                response.status(),
                file_spec.filename
            )));
        }

        if let Some(exact_len) = response.content_length() {
            total_bytes = total_bytes
                .saturating_sub(file_spec.approx_bytes)
                .saturating_add(exact_len);
        }

        let part_path = dir.join(format!("{}.part", file_spec.filename));
        let mut part_file = tokio::fs::File::create(&part_path)
            .await
            .map_err(|source| DictationError::Io {
                path: part_path.clone(),
                source,
            })?;

        let mut stream = response.bytes_stream();
        let mut file_downloaded: u64 = 0;
        let mut last_reported: u64 = 0;

        on_progress(DownloadProgress {
            model_id: spec.id,
            state: DownloadState::Downloading,
            downloaded_bytes: completed_bytes,
            total_bytes,
            percent: compute_percent(completed_bytes, total_bytes),
            current_file: Some(file_spec.filename.to_owned()),
            error: None,
        });

        while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::Relaxed) {
                drop(part_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                on_progress(DownloadProgress {
                    model_id: spec.id,
                    state: DownloadState::Cancelled,
                    downloaded_bytes: completed_bytes + file_downloaded,
                    total_bytes,
                    percent: compute_percent(completed_bytes + file_downloaded, total_bytes),
                    current_file: Some(file_spec.filename.to_owned()),
                    error: None,
                });
                return Err(DictationError::Cancelled);
            }

            let bytes = match chunk {
                Ok(b) => b,
                Err(e) => {
                    drop(part_file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    return Err(DictationError::Network(format!(
                        "Stream error for {}: {e}",
                        file_spec.filename
                    )));
                }
            };

            if let Err(source) = part_file.write_all(&bytes).await {
                drop(part_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(DictationError::Io {
                    path: part_path,
                    source,
                });
            }

            file_downloaded = file_downloaded.saturating_add(bytes.len() as u64);
            let overall = completed_bytes.saturating_add(file_downloaded);
            if overall.saturating_sub(last_reported) >= 262_144 || overall >= total_bytes {
                last_reported = overall;
                on_progress(DownloadProgress {
                    model_id: spec.id,
                    state: DownloadState::Downloading,
                    downloaded_bytes: overall,
                    total_bytes: total_bytes.max(overall),
                    percent: compute_percent(overall, total_bytes.max(overall)),
                    current_file: Some(file_spec.filename.to_owned()),
                    error: None,
                });
            }
        }

        part_file
            .flush()
            .await
            .map_err(|source| DictationError::Io {
                path: part_path.clone(),
                source,
            })?;
        drop(part_file);

        tokio::fs::rename(&part_path, &final_path)
            .await
            .map_err(|source| DictationError::Io {
                path: final_path,
                source,
            })?;

        completed_bytes = completed_bytes.saturating_add(file_downloaded);
    }

    on_progress(DownloadProgress {
        model_id: spec.id,
        state: DownloadState::Completed,
        downloaded_bytes: completed_bytes,
        total_bytes: total_bytes.max(completed_bytes),
        percent: 100.0,
        current_file: None,
        error: None,
    });

    Ok(dir)
}

fn compute_percent(downloaded: u64, total: u64) -> f32 {
    if total == 0 {
        return 0.0;
    }
    ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn spawn_mock_model_server() -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");
                    let body = format!("mock-content-for-{path}");
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn downloads_stages_and_deletes_model_files() {
        let (base_url, server) = spawn_mock_model_server().await;
        let dir = tempfile::tempdir().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let events = Arc::new(Mutex::new(Vec::new()));
        let events_cb = events.clone();

        let spec = model_spec(LocalModelId::ParakeetTdtV3Int8);
        let out_dir = download_model_from_url(dir.path(), spec, &base_url, cancel, move |p| {
            events_cb.lock().unwrap().push(p);
        })
        .await
        .unwrap();

        assert!(is_model_downloaded(
            dir.path(),
            LocalModelId::ParakeetTdtV3Int8
        ));
        assert!(model_disk_size(dir.path(), LocalModelId::ParakeetTdtV3Int8) > 0);
        for f in spec.files {
            assert!(out_dir.join(f.filename).is_file());
            assert!(!out_dir.join(format!("{}.part", f.filename)).exists());
        }

        let recorded = events.lock().unwrap();
        assert_eq!(recorded.last().unwrap().state, DownloadState::Completed);
        assert_eq!(recorded.last().unwrap().percent, 100.0);

        delete_model(dir.path(), LocalModelId::ParakeetTdtV3Int8).unwrap();
        assert!(!is_model_downloaded(
            dir.path(),
            LocalModelId::ParakeetTdtV3Int8
        ));
        server.abort();
    }

    #[tokio::test]
    async fn respects_cancellation_before_download() {
        let (base_url, server) = spawn_mock_model_server().await;
        let dir = tempfile::tempdir().unwrap();
        let cancel = Arc::new(AtomicBool::new(true));
        let spec = model_spec(LocalModelId::ParakeetTdtV3Int8);

        let result = download_model_from_url(dir.path(), spec, &base_url, cancel, |_| {}).await;
        assert!(matches!(result, Err(DictationError::Cancelled)));
        assert!(!is_model_downloaded(
            dir.path(),
            LocalModelId::ParakeetTdtV3Int8
        ));
        server.abort();
    }
}
