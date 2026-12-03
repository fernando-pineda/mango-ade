use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use mango_protocol::session::SessionId;

use super::{Daemon, Host, within};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::paste::{self, Clipboard, PasteProgress};
use crate::place::{CommandError, Connector, Places};

const MIB: usize = 1024 * 1024;

fn connector(host: &Host, place: PlaceId) -> Connector {
    let config = PlaceConfig {
        id: place.clone(),
        label: "test".to_owned(),
        target: Ok(Target::Unix(host.socket())),
    };
    Places::start(
        vec![config],
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &PlaceId| {}),
    )
    .connector(place)
    .unwrap()
}

fn session_pastes(host: &Host, session: SessionId) -> PathBuf {
    std::fs::canonicalize(host.state())
        .unwrap()
        .join("files")
        .join("pastes")
        .join(session.0.to_string())
}

fn pasted_files(host: &Host, session: SessionId) -> Vec<PathBuf> {
    let dir = session_pastes(host, session);
    if !dir.exists() {
        return Vec::new();
    }
    let mut files = Vec::new();
    for paste in std::fs::read_dir(dir).unwrap() {
        for file in std::fs::read_dir(paste.unwrap().path()).unwrap() {
            files.push(file.unwrap().path());
        }
    }
    files.sort();
    files
}

fn quoted(path: &Path) -> String {
    format!("'{}'", path.to_str().unwrap().replace('\'', r"'\''"))
}

fn ignore(_: PasteProgress) {}

fn decoded(path: &Path) -> (u32, u32, Vec<u8>) {
    let decoder = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(path).unwrap()));
    let mut reader = decoder.read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut pixels).unwrap();
    pixels.truncate(frame.buffer_size());
    (frame.width, frame.height, pixels)
}

#[tokio::test(flavor = "multi_thread")]
async fn image_data_is_uploaded_once_and_its_path_is_returned_for_host_and_local() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let rgba: Vec<u8> = (0..3 * 2 * 4).map(|index| (index * 9) as u8).collect();

    for (place, session) in [
        (PlaceId::host(), SessionId(7)),
        (PlaceId::local(), SessionId(8)),
    ] {
        let image = Clipboard::Image {
            width: 3,
            height: 2,
            rgba: rgba.clone(),
        };
        let inserted = within(paste::paste(
            &connector(&host, place.clone()),
            place.clone(),
            session,
            image,
            ignore,
        ))
        .await
        .unwrap();

        let files = pasted_files(&host, session);
        assert_eq!(files.len(), 1, "{place:?}");
        assert_eq!(inserted, files[0].to_str().unwrap(), "{place:?}");
        let name = files[0].file_name().unwrap().to_str().unwrap();
        assert!(
            name.starts_with("paste-") && name.ends_with(".png"),
            "{name}"
        );
        assert_eq!(decoded(&files[0]), (3, 2, rgba.clone()), "{place:?}");
    }
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn clipboard_text_comes_back_unchanged_and_nothing_is_uploaded() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = SessionId(7);
    let text = "echo 'it''s'\n\u{1b}[201~ two  spaces\ttab\n";

    let returned = within(paste::paste(
        &connector(&host, PlaceId::host()),
        PlaceId::host(),
        session,
        Clipboard::Text(text.to_owned()),
        ignore,
    ))
    .await
    .unwrap();
    let empty = within(paste::paste(
        &connector(&host, PlaceId::host()),
        PlaceId::host(),
        session,
        Clipboard::Empty,
        ignore,
    ))
    .await
    .unwrap();

    assert_eq!(returned, text);
    assert_eq!(empty, "");
    assert!(!session_pastes(&host, session).exists());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn files_pasted_to_the_host_are_uploaded_and_inserted_quoted_with_progress() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = SessionId(7);
    let mac = host.dir.join("mac");
    std::fs::create_dir_all(&mac).unwrap();
    let small = mac.join("it's a note.txt");
    let large = mac.join("big.bin");
    let large_bytes: Vec<u8> = (0..2 * MIB + 5).map(|index| (index % 251) as u8).collect();
    std::fs::write(&small, b"note").unwrap();
    std::fs::write(&large, &large_bytes).unwrap();
    let seen = Mutex::new(Vec::new());

    let inserted = within(paste::paste(
        &connector(&host, PlaceId::host()),
        PlaceId::host(),
        session,
        Clipboard::Files(vec![small, large]),
        |update: PasteProgress| {
            seen.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(update);
        },
    ))
    .await
    .unwrap();

    let files = pasted_files(&host, session);
    let uploaded_small = files
        .iter()
        .find(|path| path.ends_with("it's a note.txt"))
        .unwrap();
    let uploaded_large = files.iter().find(|path| path.ends_with("big.bin")).unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(
        inserted,
        format!(
            "{} {}",
            quoted(uploaded_small),
            uploaded_large.to_str().unwrap()
        )
    );
    assert_eq!(std::fs::read(uploaded_small).unwrap(), b"note");
    assert!(std::fs::read(uploaded_large).unwrap() == large_bytes);
    let large_progress: Vec<(u64, u64)> = seen
        .into_inner()
        .unwrap()
        .into_iter()
        .filter(|update| update.name == "big.bin")
        .map(|update| (update.sent, update.total))
        .collect();
    let total = large_bytes.len() as u64;
    assert_eq!(large_progress.first(), Some(&(0, total)));
    assert_eq!(large_progress.last(), Some(&(total, total)));
    assert!(large_progress.len() >= 4);
    assert!(large_progress.windows(2).all(|pair| pair[0].0 < pair[1].0));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn files_pasted_into_a_local_session_insert_their_own_paths() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = SessionId(8);
    let folder = host.dir.join("my folder");
    std::fs::create_dir_all(&folder).unwrap();
    let file = host.dir.join("plain.txt");
    std::fs::write(&file, b"x").unwrap();

    let inserted = within(paste::paste_files(
        &connector(&host, PlaceId::local()),
        PlaceId::local(),
        session,
        vec![file.clone(), folder.clone()],
        ignore,
    ))
    .await
    .unwrap();

    assert_eq!(
        inserted,
        format!("{} {}", file.to_str().unwrap(), quoted(&folder))
    );
    assert!(!session_pastes(&host, session).exists());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paste_that_cannot_be_uploaded_returns_an_error_and_uploads_nothing() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = SessionId(7);
    let present = host.dir.join("present.txt");
    std::fs::write(&present, b"x").unwrap();
    let with_newline = host.dir.join("two\nlines.txt");
    std::fs::write(&with_newline, b"x").unwrap();
    let folder = host.dir.join("folder");
    std::fs::create_dir_all(&folder).unwrap();
    let host_connector = connector(&host, PlaceId::host());

    for paths in [
        vec![present.clone(), host.dir.join("missing.txt")],
        vec![present.clone(), with_newline.clone()],
        vec![folder],
    ] {
        let failed = within(paste::paste_files(
            &host_connector,
            PlaceId::host(),
            session,
            paths.clone(),
            ignore,
        ))
        .await;
        assert!(
            matches!(failed, Err(CommandError::Refused(_))),
            "{paths:?}: {failed:?}"
        );
    }
    let local = within(paste::paste_files(
        &connector(&host, PlaceId::local()),
        PlaceId::local(),
        session,
        vec![with_newline],
        ignore,
    ))
    .await;
    assert!(matches!(local, Err(CommandError::Refused(_))), "{local:?}");
    assert!(pasted_files(&host, session).is_empty());

    daemon.stop().await;
    let unreachable = within(paste::paste(
        &host_connector,
        PlaceId::host(),
        session,
        Clipboard::Image {
            width: 1,
            height: 1,
            rgba: vec![0; 4],
        },
        ignore,
    ))
    .await;
    assert!(
        matches!(unreachable, Err(CommandError::Client(_))),
        "{unreachable:?}"
    );
    assert!(pasted_files(&host, session).is_empty());
}

#[test]
fn clipboard_text_helpers_validate_size_and_empty_states() {
    assert!(paste::validate_clipboard_text("").is_ok());
    assert!(paste::validate_clipboard_text("hello 日本語").is_ok());
    assert!(paste::validate_clipboard_text(&"a".repeat(paste::MAX_CLIPBOARD_TEXT_BYTES)).is_ok());
    assert!(matches!(
        paste::validate_clipboard_text(&"a".repeat(paste::MAX_CLIPBOARD_TEXT_BYTES + 1)),
        Err(CommandError::Refused(_))
    ));

    assert_eq!(paste::normalize_clipboard_text(String::new()), None);
    assert_eq!(
        paste::normalize_clipboard_text("  line 1\nline 2  ".to_owned()),
        Some("  line 1\nline 2  ".to_owned())
    );

    assert!(paste::is_empty_clipboard_message("Clipboard is empty"));
    assert!(paste::is_empty_clipboard_message(
        "The clipboard contents were not available in the requested format or the clipboard is empty."
    ));
    assert!(paste::is_empty_clipboard_message("Content not available"));
    assert!(!paste::is_empty_clipboard_message("permission denied"));
}
