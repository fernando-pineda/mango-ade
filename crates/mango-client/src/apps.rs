use std::io;
use std::time::Duration;

use mango_protocol::apps::{
    AppFile, AppUpload, Apps, AppsRequest, AppsResponse, MAX_INLINE_BYTES, MAX_TRANSFER_CHUNK_BYTES,
};

use crate::{Client, ClientError};

pub async fn send(
    client: &mut Client,
    mut request: AppsRequest,
) -> Result<AppsResponse, ClientError> {
    let (files, uploads) = match &mut request {
        AppsRequest::Create { draft, .. } => (&mut draft.files, &mut draft.uploads),
        AppsRequest::Update { patch, .. } => (&mut patch.files, &mut patch.uploads),
        _ => return client.request::<Apps>(request).await,
    };
    let mut budget = MAX_INLINE_BYTES;
    let (inline, oversized): (Vec<AppFile>, Vec<AppFile>) =
        std::mem::take(files).into_iter().partition(|file| {
            let fits = file.content.len() <= budget;
            if fits {
                budget -= file.content.len();
            }
            fits
        });
    *files = inline;
    let mut started = Vec::new();
    for file in oversized {
        match upload(client, &file.content).await {
            Ok(AppsResponse::Upload(upload)) => {
                started.push(upload.clone());
                uploads.push(AppUpload {
                    path: file.path,
                    upload,
                });
            }
            outcome => {
                discard(client, started).await;
                return outcome;
            }
        }
    }
    let outcome = client.request::<Apps>(request).await;
    if !matches!(outcome, Ok(AppsResponse::Manifest(_))) {
        discard(client, started).await;
    }
    outcome
}

pub async fn read_file(
    client: &mut Client,
    slug: &str,
    path: &str,
    chunk_timeout: Duration,
) -> Result<AppsResponse, ClientError> {
    let mut content = Vec::new();
    let mut reading = None;
    loop {
        let range = AppsRequest::FileRange {
            slug: slug.to_owned(),
            path: path.to_owned(),
            offset: content.len() as u64,
            length: MAX_TRANSFER_CHUNK_BYTES as u64,
        };
        let response = tokio::time::timeout(chunk_timeout, client.request::<Apps>(range))
            .await
            .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
        let AppsResponse::FileRange {
            size,
            generation,
            data,
        } = response
        else {
            return Ok(response);
        };
        if reading.is_some_and(|reading| reading != generation) {
            content.clear();
            reading = None;
            continue;
        }
        reading = Some(generation);
        if data.is_empty() && (content.len() as u64) < size {
            return Err(ClientError::UnexpectedFrame);
        }
        content.extend_from_slice(&data);
        if content.len() as u64 >= size {
            return Ok(AppsResponse::File(AppFile {
                path: path.to_owned(),
                content,
            }));
        }
    }
}

async fn upload(client: &mut Client, content: &[u8]) -> Result<AppsResponse, ClientError> {
    let begin = AppsRequest::BeginUpload {
        size: content.len() as u64,
    };
    let upload = match client.request::<Apps>(begin).await? {
        AppsResponse::Upload(upload) => upload,
        other => return Ok(other),
    };
    for (index, chunk) in content.chunks(MAX_TRANSFER_CHUNK_BYTES).enumerate() {
        let sent = AppsRequest::UploadChunk {
            upload: upload.clone(),
            offset: (index * MAX_TRANSFER_CHUNK_BYTES) as u64,
            data: chunk.to_vec(),
        };
        let outcome = client.request::<Apps>(sent).await;
        if !matches!(outcome, Ok(AppsResponse::Accepted)) {
            discard(client, vec![upload]).await;
            return outcome;
        }
    }
    Ok(AppsResponse::Upload(upload))
}

async fn discard(client: &mut Client, uploads: Vec<String>) {
    if uploads.is_empty() {
        return;
    }
    if let Err(error) = client
        .request::<Apps>(AppsRequest::DiscardUploads { uploads })
        .await
    {
        eprintln!("cannot discard app uploads: {error}");
    }
}
