use std::fs;
use std::path::PathBuf;

use mango_files::FilesService;
use mango_files::family::{
    FilesError, FilesRequest, FilesResponse, MAX_CHUNK, PREVIEW_LENGTH, Preview, PreviewKind,
};
use mango_protocol::session::SessionId;

use crate::support::{Host, read};

const SESSION: SessionId = SessionId(7);

fn pattern(length: usize) -> Vec<u8> {
    (0..length).map(|index| (index % 251) as u8).collect()
}

async fn preview_kind(host: &mut Host, name: &str, bytes: &[u8]) -> PreviewKind {
    let path = host.work.join(name);
    fs::write(&path, bytes).unwrap();
    match host.call(FilesRequest::Preview { path }).await {
        FilesResponse::Preview(preview) => preview.kind,
        other => panic!("preview failed: {other:?}"),
    }
}

fn paste(name: &str, bytes: &[u8]) -> FilesRequest {
    FilesRequest::Paste {
        session: SESSION,
        name: name.to_owned(),
        bytes: bytes.to_vec(),
    }
}

fn bmp_header() -> Vec<u8> {
    let mut header = b"BM".to_vec();
    header.extend_from_slice(&70_u32.to_le_bytes());
    header.extend_from_slice(&[0; 4]);
    header.extend_from_slice(&54_u32.to_le_bytes());
    header.extend_from_slice(&40_u32.to_le_bytes());
    header.extend_from_slice(&[0; 52]);
    header
}

fn text_with_transport_stream_sync_bytes() -> Vec<u8> {
    let mut text = vec![b'x'; 5 * 188];
    for packet in 0..5 {
        text[packet * 188] = b'G';
    }
    text
}

#[tokio::test]
async fn reads_are_capped_at_one_chunk_and_end_with_an_empty_chunk() {
    let mut host = Host::start().await;
    let content = pattern(3 * MAX_CHUNK as usize + 10);
    let path = host.work.join("data.bin");
    fs::write(&path, &content).unwrap();
    let chunk = MAX_CHUNK as usize;

    let first = host.call(read(&path, 0, u32::MAX)).await;
    let tail = host
        .call(read(&path, 3 * u64::from(MAX_CHUNK), MAX_CHUNK))
        .await;
    let end = host
        .call(read(&path, content.len() as u64, MAX_CHUNK))
        .await;

    assert_eq!(first, FilesResponse::Chunk(content[..chunk].to_vec()));
    assert_eq!(tail, FilesResponse::Chunk(content[3 * chunk..].to_vec()));
    assert_eq!(end, FilesResponse::Chunk(Vec::new()));
}

#[tokio::test]
async fn preview_returns_the_first_bytes_and_the_full_size() {
    let mut host = Host::start().await;
    let content = vec![b'a'; 100_000];
    let path = host.work.join("long.txt");
    fs::write(&path, &content).unwrap();

    let preview = host.call(FilesRequest::Preview { path }).await;

    assert_eq!(
        preview,
        FilesResponse::Preview(Preview {
            kind: PreviewKind::Text,
            size: content.len() as u64,
            bytes: content[..PREVIEW_LENGTH as usize].to_vec(),
        })
    );
}

#[tokio::test]
async fn preview_detects_images_videos_text_and_other() {
    let mut host = Host::start().await;
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    let mp4 = b"\0\0\0\x20ftypisom\0\0\x02\0isomiso2";
    let webm = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01";
    let multibyte_cut = "año".as_bytes()[..2].to_vec();

    assert_eq!(
        preview_kind(&mut host, "a.png", png).await,
        PreviewKind::Image
    );
    assert_eq!(
        preview_kind(&mut host, "a.bmp", &bmp_header()).await,
        PreviewKind::Image
    );
    assert_eq!(
        preview_kind(&mut host, "a.mp4", mp4).await,
        PreviewKind::Video
    );
    assert_eq!(
        preview_kind(&mut host, "a.webm", webm).await,
        PreviewKind::Video
    );
    assert_eq!(
        preview_kind(&mut host, "a.txt", "señal\n".as_bytes()).await,
        PreviewKind::Text
    );
    assert_eq!(
        preview_kind(&mut host, "cut.txt", &multibyte_cut).await,
        PreviewKind::Text
    );
    assert_eq!(
        preview_kind(&mut host, "a.bin", b"ab\0cd").await,
        PreviewKind::Other
    );
    assert_eq!(
        preview_kind(&mut host, "bad.txt", b"ab\xffcd").await,
        PreviewKind::Other
    );
}

#[tokio::test]
async fn text_that_starts_like_bmp_or_transport_stream_previews_as_text() {
    let mut host = Host::start().await;
    let bmw = b"BMW 320i service history, 2019 to 2026\n";
    let stream_like = text_with_transport_stream_sync_bytes();

    assert_eq!(
        preview_kind(&mut host, "bmw.txt", bmw).await,
        PreviewKind::Text
    );
    assert_eq!(
        preview_kind(&mut host, "g.txt", &stream_like).await,
        PreviewKind::Text
    );
}

#[tokio::test]
async fn paste_stores_bytes_under_the_session_directory_without_collisions() {
    let mut host = Host::start().await;
    let state = fs::canonicalize(host.state.path()).unwrap();
    let session_dir = state.join("pastes").join(SESSION.0.to_string());

    let FilesResponse::Pasted(first) = host.call(paste("shot.png", b"one")).await else {
        panic!("paste failed");
    };
    let FilesResponse::Pasted(second) = host.call(paste("shot.png", b"two")).await else {
        panic!("paste failed");
    };

    assert_ne!(first, second);
    for (path, bytes) in [(&first, b"one"), (&second, b"two")] {
        assert!(path.is_absolute() && path.starts_with(&session_dir));
        assert_eq!(path.file_name().unwrap(), "shot.png");
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
}

#[tokio::test]
async fn paste_refuses_names_that_are_not_one_plain_component() {
    let mut host = Host::start().await;
    let invalid = FilesResponse::Error(FilesError::InvalidName);

    for name in ["", ".", "..", "../escape", "a/b", "/etc/passwd", "dir/"] {
        assert_eq!(host.call(paste(name, b"x")).await, invalid, "{name}");
    }
    let pastes: Vec<PathBuf> = fs::read_dir(host.state.join("pastes"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(pastes, Vec::<PathBuf>::new());
}

#[tokio::test]
async fn pastes_of_an_ended_session_are_removed() {
    let mut host = Host::start().await;
    let FilesResponse::Pasted(kept) = host
        .call(FilesRequest::Paste {
            session: SessionId(8),
            name: "kept.png".to_owned(),
            bytes: b"kept".to_vec(),
        })
        .await
    else {
        panic!("paste failed");
    };
    let FilesResponse::Pasted(ended) = host.call(paste("shot.png", b"one")).await else {
        panic!("paste failed");
    };
    let service = FilesService::open(host.state.path()).unwrap();

    service.remove_pastes(SESSION).await.unwrap();
    service.remove_pastes(SESSION).await.unwrap();

    let state = fs::canonicalize(host.state.path()).unwrap();
    assert!(!state.join("pastes").join(SESSION.0.to_string()).exists());
    assert!(!ended.exists());
    assert_eq!(fs::read(&kept).unwrap(), b"kept");
}
