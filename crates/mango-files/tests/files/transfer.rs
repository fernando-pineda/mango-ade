use std::fs;
use std::path::PathBuf;

use mango_files::FilesService;
use mango_files::family::{
    FilesError, FilesRequest, FilesResponse, MAX_CHUNK, PREVIEW_LENGTH, Preview, PreviewKind,
};
use mango_protocol::session::SessionId;

use crate::support::{Host, chunk, read};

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

fn paste_begin(session: SessionId, name: &str, size: usize) -> FilesRequest {
    FilesRequest::PasteBegin {
        session,
        name: name.to_owned(),
        size: size as u64,
    }
}

async fn paste(host: &mut Host, session: SessionId, name: &str, bytes: &[u8]) -> PathBuf {
    let FilesResponse::Upload(status) = host.call(paste_begin(session, name, bytes.len())).await
    else {
        panic!("paste begin failed");
    };
    let mut offset = 0;
    for piece in bytes.chunks(MAX_CHUNK as usize) {
        let response = host.call(chunk(status.upload, offset, piece)).await;
        assert!(matches!(response, FilesResponse::Upload(_)), "{response:?}");
        offset += piece.len() as u64;
    }
    let committed = host
        .call(FilesRequest::UploadCommit {
            upload: status.upload,
        })
        .await;
    assert!(
        matches!(committed, FilesResponse::Entry(_)),
        "{committed:?}"
    );
    status.path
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
async fn paste_stores_chunked_bytes_under_the_session_directory_without_collisions() {
    let mut host = Host::start().await;
    let state = fs::canonicalize(host.state.path()).unwrap();
    let session_dir = state.join("pastes").join(SESSION.0.to_string());
    let large = pattern(2 * MAX_CHUNK as usize + 3);

    let first = paste(&mut host, SESSION, "shot.png", b"one").await;
    let second = paste(&mut host, SESSION, "shot.png", &large).await;

    assert_ne!(first.parent(), second.parent());
    for (path, bytes) in [(&first, b"one".as_slice()), (&second, large.as_slice())] {
        assert!(path.is_absolute() && path.starts_with(&session_dir));
        assert_eq!(path.file_name().unwrap(), "shot.png");
        assert!(fs::read(path).unwrap() == bytes);
        let names: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["shot.png"]);
    }
}

#[tokio::test]
async fn paste_refuses_names_that_are_not_one_plain_component() {
    let mut host = Host::start().await;
    let invalid = FilesResponse::Error(FilesError::InvalidName);

    for name in ["", ".", "..", "../escape", "a/b", "/etc/passwd", "dir/"] {
        assert_eq!(
            host.call(paste_begin(SESSION, name, 1)).await,
            invalid,
            "{name}"
        );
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
    let kept = paste(&mut host, SessionId(8), "kept.png", b"kept").await;
    let ended = paste(&mut host, SESSION, "shot.png", b"one").await;
    let FilesResponse::Upload(unfinished) = host.call(paste_begin(SESSION, "half.png", 10)).await
    else {
        panic!("paste begin failed");
    };
    let service = FilesService::open(host.state.path()).unwrap();

    service.remove_pastes(SESSION).await.unwrap();
    service.remove_pastes(SESSION).await.unwrap();

    let state = fs::canonicalize(host.state.path()).unwrap();
    assert!(!state.join("pastes").join(SESSION.0.to_string()).exists());
    assert!(!ended.exists());
    assert!(!unfinished.path.parent().unwrap().exists());
    assert_eq!(fs::read(&kept).unwrap(), b"kept");
}
