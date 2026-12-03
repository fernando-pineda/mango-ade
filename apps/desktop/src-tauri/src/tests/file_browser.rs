use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, mpsc as blocking};

use mango_client::Client;
use mango_protocol::bus::{Bus, BusRequest, BusResponse};
use mango_protocol::session::SessionId;
use tokio::sync::{mpsc, oneshot};

use super::{Daemon, Host, KNOWN_SESSION, Served, within};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::file_browser::transfers::{TransferState, numbered, transfer_name};
use crate::file_browser::{self, EntryDto, EntryKindDto, PreviewDto, TransferDto, Transfers};
use crate::place::{CommandError, Connector, Places};

const MIB: usize = 1024 * 1024;

fn host_places(host: &Host) -> Places {
    let config = PlaceConfig {
        id: PlaceId::host(),
        label: "host".to_owned(),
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
}

fn folder(host: &Host, name: &str) -> PathBuf {
    let path = host.dir.join(name);
    std::fs::create_dir_all(&path).unwrap();
    path
}

fn pattern(length: usize, seed: u8) -> Vec<u8> {
    (0..length)
        .map(|index| (index % 251) as u8 ^ seed)
        .collect()
}

type Cut = (oneshot::Sender<()>, blocking::Receiver<()>);

struct Recorder {
    updates: mpsc::UnboundedReceiver<TransferDto>,
    transfers: Transfers,
}

impl Recorder {
    fn new() -> Self {
        Self::with_cut(None)
    }

    fn with_cut(cut: Option<Cut>) -> Self {
        let (sender, updates) = mpsc::unbounded_channel();
        let cut = Mutex::new(cut);
        let transfers = Transfers::new(Arc::new(move |dto: &TransferDto| {
            let _ = sender.send(dto.clone());
            if dto.state == TransferState::Running && dto.transferred > 0 {
                let armed = cut.lock().unwrap_or_else(PoisonError::into_inner).take();
                if let Some((reached, resume)) = armed {
                    reached.send(()).unwrap();
                    resume.recv().unwrap();
                }
            }
        }));
        Self { updates, transfers }
    }

    async fn until(&mut self, accept: impl Fn(&TransferDto) -> bool) -> TransferDto {
        within(async {
            loop {
                let dto = self.updates.recv().await.unwrap();
                if accept(&dto) {
                    return dto;
                }
            }
        })
        .await
    }

    async fn settled(&mut self, id: u64) -> TransferDto {
        self.until(|dto| {
            dto.id == id
                && matches!(
                    dto.state,
                    TransferState::Done | TransferState::Failed { .. }
                )
        })
        .await
    }

    async fn settled_all(&mut self, count: usize) -> Vec<TransferDto> {
        let mut settled = Vec::new();
        while settled.len() < count {
            settled.push(
                self.until(|dto| {
                    matches!(
                        dto.state,
                        TransferState::Done | TransferState::Failed { .. }
                    )
                })
                .await,
            );
        }
        settled.sort_by_key(|dto| dto.id);
        settled
    }
}

struct Interruption {
    reached: oneshot::Receiver<()>,
    resume: blocking::Sender<()>,
}

fn interruption() -> (Cut, Interruption) {
    let (reached_sender, reached) = oneshot::channel();
    let (resume, resume_receiver) = blocking::channel();
    (
        (reached_sender, resume_receiver),
        Interruption { reached, resume },
    )
}

impl Interruption {
    async fn stop_daemon_mid_transfer(self, daemon: Daemon) {
        within(self.reached).await.unwrap();
        daemon.stop().await;
        self.resume.send(()).unwrap();
    }
}

fn names(entries: &[EntryDto]) -> Vec<(&str, EntryKindDto)> {
    entries
        .iter()
        .map(|entry| (entry.name.as_str(), entry.kind))
        .collect()
}

fn leftovers(dir: &Path, needle: &str) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(needle))
        .collect()
}

fn connector(places: &Places) -> Connector {
    places.connector(PlaceId::host()).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn listing_puts_folders_first_in_name_order_and_leaves_out_non_utf8_names() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "listing");
    std::fs::create_dir(root.join("beta")).unwrap();
    std::fs::create_dir(root.join("Alpha")).unwrap();
    std::fs::write(root.join("b.txt"), b"b").unwrap();
    std::fs::write(root.join("A.txt"), b"aa").unwrap();
    std::fs::write(root.join(".hidden"), b"").unwrap();
    std::os::unix::fs::symlink("b.txt", root.join("link")).unwrap();
    #[cfg(not(target_os = "macos"))]
    {
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::OsStr::from_bytes(b"bad\xff");
        std::fs::write(root.join(name), b"").unwrap();
    }

    let entries = file_browser::list(&connector(&places), root).await.unwrap();

    assert_eq!(
        names(&entries),
        vec![
            ("Alpha", EntryKindDto::Directory),
            ("beta", EntryKindDto::Directory),
            (".hidden", EntryKindDto::File),
            ("A.txt", EntryKindDto::File),
            ("b.txt", EntryKindDto::File),
            ("link", EntryKindDto::Symlink),
        ]
    );
    assert_eq!(entries[3].size, 2);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn listing_returns_every_entry_past_one_page() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "many");
    for index in 0..1500 {
        std::fs::write(root.join(format!("f{index:04}")), b"").unwrap();
    }

    let entries = file_browser::list(&connector(&places), root).await.unwrap();

    assert_eq!(entries.len(), 1500);
    assert_eq!(entries[1499].name, "f1499");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn listing_a_missing_folder_or_a_file_is_refused() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "refused");
    std::fs::write(root.join("file"), b"x").unwrap();

    let missing = file_browser::list(&connector(&places), root.join("gone")).await;
    let file = file_browser::list(&connector(&places), root.join("file")).await;

    assert!(
        matches!(missing, Err(CommandError::Refused(reason)) if reason == "the path does not exist")
    );
    assert!(matches!(file, Err(CommandError::Refused(reason)) if reason == "not a folder"));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_place_lists_through_its_own_daemon_and_local_outlives_the_host() {
    let host = Host::new();
    let local = Host::new();
    let host_daemon = Daemon::sessions(&host).await;
    let local_daemon = Daemon::sessions(&local).await;
    let place = |id, label: &str, owner: &Host| PlaceConfig {
        id,
        label: label.to_owned(),
        target: Ok(Target::Unix(owner.socket())),
    };
    let places = Places::start(
        vec![
            place(PlaceId::host(), "host", &host),
            place(PlaceId::local(), "mac", &local),
        ],
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &PlaceId| {}),
    );
    let host_root = folder(&host, "remote");
    std::fs::write(host_root.join("server.log"), b"s").unwrap();
    let local_root = folder(&local, "here");
    std::fs::write(local_root.join("notes.txt"), b"n").unwrap();
    let to_host = places.connector(PlaceId::host()).unwrap();
    let to_local = places.connector(PlaceId::local()).unwrap();

    let on_host = file_browser::list(&to_host, host_root.clone())
        .await
        .unwrap();
    let on_local = file_browser::list(&to_local, local_root.clone())
        .await
        .unwrap();
    host_daemon.stop().await;
    let host_gone = file_browser::list(&to_host, host_root).await;
    let local_after = file_browser::list(&to_local, local_root).await.unwrap();

    assert_eq!(names(&on_host), vec![("server.log", EntryKindDto::File)]);
    assert_eq!(names(&on_local), vec![("notes.txt", EntryKindDto::File)]);
    assert!(host_gone.is_err());
    assert_eq!(names(&local_after), vec![("notes.txt", EntryKindDto::File)]);
    local_daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn text_preview_is_marked_truncated_only_past_the_preview_length() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "preview");
    std::fs::write(root.join("short.txt"), "héllo\n").unwrap();
    std::fs::write(root.join("long.txt"), "é".repeat(40 * 1024)).unwrap();

    let short = file_browser::preview(&connector(&places), root.join("short.txt"))
        .await
        .unwrap();
    let long = file_browser::preview(&connector(&places), root.join("long.txt"))
        .await
        .unwrap();

    assert_eq!(
        short,
        PreviewDto::Text {
            text: "héllo\n".to_owned(),
            size: 7,
            truncated: false
        }
    );
    let PreviewDto::Text {
        text,
        size,
        truncated,
    } = long
    else {
        panic!("long text not previewed as text: {long:?}");
    };
    assert_eq!((text.len(), size, truncated), (64 * 1024, 80 * 1024, true));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn image_preview_reads_the_whole_image_also_through_a_symlink() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "images");
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend(pattern(3 * MIB, 7));
    std::fs::write(root.join("picture.png"), &png).unwrap();
    std::os::unix::fs::symlink("picture.png", root.join("alias.png")).unwrap();
    std::fs::write(root.join("binary.bin"), [0u8, 1, 2, 0, 255]).unwrap();

    let preview = file_browser::preview(&connector(&places), root.join("alias.png"))
        .await
        .unwrap();
    let bytes = file_browser::image(&connector(&places), root.join("alias.png"))
        .await
        .unwrap();
    let binary = file_browser::preview(&connector(&places), root.join("binary.bin"))
        .await
        .unwrap();

    assert_eq!(
        preview,
        PreviewDto::Image {
            size: png.len() as u64
        }
    );
    assert!(bytes == png, "image bytes differ from the file");
    assert_eq!(binary, PreviewDto::Other { size: 5 });
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_image_over_the_limit_is_refused() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let root = folder(&host, "huge");
    let path = root.join("huge.png");
    std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(32 * MIB as u64 + 1)
        .unwrap();

    let refused = file_browser::image(&connector(&places), path).await;

    assert!(
        matches!(refused, Err(CommandError::Refused(reason)) if reason == "the image is larger than 32 MiB")
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn upload_reaches_a_free_name_with_the_same_bytes() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    let data = pattern(5 * MIB + 17, 3);
    std::fs::write(mac.join("data.bin"), &data).unwrap();
    std::fs::write(mac.join("empty.txt"), b"").unwrap();
    std::fs::write(remote.join("data.bin"), b"older").unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("data.bin"), mac.join("empty.txt")],
            remote.clone(),
        )
        .await;
    let settled = recorder.settled_all(2).await;

    assert_eq!(settled[0].state, TransferState::Done);
    assert_eq!(
        settled[0].remote,
        remote.join("data (1).bin").to_string_lossy()
    );
    assert_eq!(settled[0].transferred, data.len() as u64);
    assert!(std::fs::read(remote.join("data (1).bin")).unwrap() == data);
    assert_eq!(std::fs::read(remote.join("data.bin")).unwrap(), b"older");
    assert_eq!(settled[1].state, TransferState::Done);
    assert_eq!(std::fs::read(remote.join("empty.txt")).unwrap(), b"");
    assert!(leftovers(&remote, ".mango-upload-").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_uploads_of_one_name_into_one_folder_get_two_names() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let first = folder(&host, "first");
    let second = folder(&host, "second");
    let remote = folder(&host, "remote");
    std::fs::write(first.join("same.txt"), pattern(3 * MIB, 1)).unwrap();
    std::fs::write(second.join("same.txt"), pattern(3 * MIB, 2)).unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![first.join("same.txt"), second.join("same.txt")],
            remote.clone(),
        )
        .await;
    let settled = recorder.settled_all(2).await;

    assert!(settled.iter().all(|dto| dto.state == TransferState::Done));
    let mut uploaded = vec![
        std::fs::read(remote.join("same.txt")).unwrap(),
        std::fs::read(remote.join("same (1).txt")).unwrap(),
    ];
    uploaded.sort();
    let mut sources = vec![pattern(3 * MIB, 1), pattern(3 * MIB, 2)];
    sources.sort();
    assert!(
        uploaded == sources,
        "each source must land whole under its own name"
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_folder_becomes_a_failed_row() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    std::fs::create_dir(mac.join("photos")).unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("photos")],
            remote.clone(),
        )
        .await;
    let row = recorder.settled_all(1).await.remove(0);

    assert_eq!(
        row.state,
        TransferState::Failed {
            reason: "folders are not uploaded".to_owned()
        }
    );
    assert!(!remote.join("photos").exists());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn upload_resumes_from_the_host_offset_after_the_host_stops() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    let data = pattern(8 * MIB + 5, 9);
    std::fs::write(mac.join("big.bin"), &data).unwrap();
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("big.bin")],
            remote.clone(),
        )
        .await;
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    let daemon = Daemon::sessions(&host).await;
    let resumed = recorder
        .until(|dto| dto.state == TransferState::Running && dto.transferred > 0)
        .await;
    let done = recorder.settled(interrupted.id).await;

    assert!(interrupted.transferred >= MIB as u64);
    assert!(
        resumed.transferred >= interrupted.transferred,
        "the upload restarted from zero"
    );
    assert_eq!(done.state, TransferState::Done);
    assert!(std::fs::read(remote.join("big.bin")).unwrap() == data);
    assert!(leftovers(&remote, ".mango-upload-").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn upload_restarts_when_the_mac_file_changed_between_attempts() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    std::fs::write(mac.join("edit.bin"), pattern(4 * MIB, 1)).unwrap();
    let changed = pattern(6 * MIB, 2);
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("edit.bin")],
            remote.clone(),
        )
        .await;
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    std::fs::write(mac.join("edit.bin"), &changed).unwrap();
    let daemon = Daemon::sessions(&host).await;
    let done = recorder.settled(interrupted.id).await;

    assert_eq!(done.state, TransferState::Done);
    assert_eq!(done.size, changed.len() as u64);
    assert!(std::fs::read(remote.join("edit.bin")).unwrap() == changed);
    assert!(leftovers(&remote, ".mango-upload-").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_a_running_upload_leaves_no_temp_on_the_host() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    std::fs::write(mac.join("big.bin"), pattern(8 * MIB, 4)).unwrap();
    let (cut, interruption) = interruption();
    let recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("big.bin")],
            remote.clone(),
        )
        .await;
    within(interruption.reached).await.unwrap();
    let id = recorder.transfers.list()[0].id;
    recorder.transfers.remove(id);
    interruption.resume.send(()).unwrap();

    within(async {
        while !leftovers(&remote, ".mango-upload-").is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(recorder.transfers.list().is_empty());
    assert!(!remote.join("big.bin").exists());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn download_lands_under_a_free_name_with_no_partial_left() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    let data = pattern(3 * MIB + 1, 5);
    std::fs::write(remote.join("report.pdf"), &data).unwrap();
    std::fs::write(downloads.join("report.pdf"), b"mine").unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("report.pdf"),
            downloads.clone(),
        )
        .unwrap();
    let done = recorder.settled_all(1).await.remove(0);

    assert_eq!(done.state, TransferState::Done);
    assert_eq!(
        done.local,
        downloads.join("report (1).pdf").to_string_lossy()
    );
    assert!(std::fs::read(downloads.join("report (1).pdf")).unwrap() == data);
    assert_eq!(
        std::fs::read(downloads.join("report.pdf")).unwrap(),
        b"mine"
    );
    assert!(leftovers(&downloads, ".mango-download").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stale_partial_is_truncated_and_same_named_downloads_stay_apart() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let first = folder(&host, "a");
    let second = folder(&host, "b");
    let downloads = folder(&host, "downloads");
    std::fs::write(first.join("report.pdf"), pattern(2 * MIB, 1)).unwrap();
    std::fs::write(second.join("report.pdf"), pattern(3 * MIB, 2)).unwrap();
    std::fs::write(
        downloads.join("report.pdf.1.mango-download"),
        pattern(MIB, 99),
    )
    .unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            first.join("report.pdf"),
            downloads.clone(),
        )
        .unwrap();
    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            second.join("report.pdf"),
            downloads.clone(),
        )
        .unwrap();
    let settled = recorder.settled_all(2).await;

    assert!(settled.iter().all(|dto| dto.state == TransferState::Done));
    for dto in &settled {
        let expected = std::fs::read(&dto.remote).unwrap();
        assert!(
            std::fs::read(&dto.local).unwrap() == expected,
            "{} has the wrong bytes",
            dto.local
        );
    }
    let mut published: Vec<&str> = settled.iter().map(|dto| dto.local.as_str()).collect();
    published.sort_unstable();
    let expected = [
        downloads.join("report (1).pdf"),
        downloads.join("report.pdf"),
    ];
    assert_eq!(
        published,
        expected
            .iter()
            .map(|path| path.to_str().unwrap())
            .collect::<Vec<_>>()
    );
    assert!(leftovers(&downloads, ".mango-download").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn download_resumes_after_the_host_stops() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    let data = pattern(8 * MIB + 3, 6);
    std::fs::write(remote.join("big.bin"), &data).unwrap();
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("big.bin"),
            downloads.clone(),
        )
        .unwrap();
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    let daemon = Daemon::sessions(&host).await;
    let resumed = recorder
        .until(|dto| dto.state == TransferState::Running && dto.transferred > 0)
        .await;
    let done = recorder.settled(interrupted.id).await;

    assert!(
        resumed.transferred >= interrupted.transferred,
        "the download restarted from zero"
    );
    assert_eq!(done.state, TransferState::Done);
    assert!(std::fs::read(downloads.join("big.bin")).unwrap() == data);
    assert!(leftovers(&downloads, ".mango-download").is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn download_restarts_when_the_host_file_changed_between_attempts() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    std::fs::write(remote.join("log.txt"), pattern(6 * MIB, 1)).unwrap();
    let changed = pattern(4 * MIB, 2);
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("log.txt"),
            downloads.clone(),
        )
        .unwrap();
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    std::fs::write(remote.join("log.txt"), &changed).unwrap();
    let daemon = Daemon::sessions(&host).await;
    let done = recorder.settled(interrupted.id).await;

    assert_eq!(done.state, TransferState::Done);
    assert!(std::fs::read(downloads.join("log.txt")).unwrap() == changed);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn downloading_a_symlink_gives_the_target_bytes() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    let data = pattern(2 * MIB + 9, 8);
    std::fs::write(remote.join("target.bin"), &data).unwrap();
    std::os::unix::fs::symlink("target.bin", remote.join("alias.bin")).unwrap();
    let mut recorder = Recorder::new();

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("alias.bin"),
            downloads.clone(),
        )
        .unwrap();
    let done = recorder.settled_all(1).await.remove(0);

    assert_eq!(
        (done.state, done.size),
        (TransferState::Done, data.len() as u64)
    );
    assert!(std::fs::read(downloads.join("alias.bin")).unwrap() == data);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_a_download_deletes_its_partial() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    std::fs::write(remote.join("big.bin"), pattern(8 * MIB, 3)).unwrap();
    let (cut, interruption) = interruption();
    let recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("big.bin"),
            downloads.clone(),
        )
        .unwrap();
    within(interruption.reached).await.unwrap();
    let id = recorder.transfers.list()[0].id;
    recorder.transfers.remove(id);
    interruption.resume.send(()).unwrap();

    within(async {
        while !leftovers(&downloads, ".mango-download").is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(!downloads.join("big.bin").exists());
    daemon.stop().await;
}

#[test]
fn a_transfer_path_must_name_a_file() {
    for path in ["/srv/data/", "/srv/data/.", "/srv/data/..", "/"] {
        assert_eq!(transfer_name(Path::new(path)), None, "{path} was accepted");
    }
    assert_eq!(
        transfer_name(Path::new("/srv/data/report.pdf")).as_deref(),
        Some("report.pdf")
    );
}

#[test]
fn numbered_names_keep_the_extension_and_whole_names_without_one() {
    let cases = [
        ("report.pdf", "report (1).pdf"),
        ("archive.tar.gz", "archive.tar (1).gz"),
        (".bashrc", ".bashrc (1)"),
        ("name.", "name. (1)"),
        ("README", "README (1)"),
        ("report (1).pdf", "report (1) (1).pdf"),
    ];
    for (name, expected) in cases {
        assert_eq!(numbered(name, 1), expected);
    }
    assert_eq!(numbered("report.pdf", 0), "report.pdf");
}

#[tokio::test(flavor = "multi_thread")]
async fn send_path_reaches_the_session_inbox_and_an_unknown_session_is_not_found() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Bus).await;
    let places = host_places(&host);

    file_browser::send_path(
        &connector(&places),
        KNOWN_SESSION,
        "/srv/data/report.pdf".to_owned(),
    )
    .await
    .unwrap();
    let unknown =
        file_browser::send_path(&connector(&places), SessionId(999), "/x".to_owned()).await;

    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    let history = client
        .request::<Bus>(BusRequest::History {
            session: KNOWN_SESSION,
            last: 10,
        })
        .await
        .unwrap();
    let BusResponse::Messages(messages) = history else {
        panic!("history failed: {history:?}");
    };
    assert_eq!(messages.len(), 1);
    assert_eq!(
        (messages[0].from, messages[0].text.as_str()),
        (None, "/srv/data/report.pdf")
    );
    assert!(matches!(
        unknown,
        Err(CommandError::NotFound(SessionId(999)))
    ));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_download_removes_its_partial() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let downloads = folder(&host, "downloads");
    std::fs::write(remote.join("big.bin"), pattern(8 * MIB, 5)).unwrap();
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .download(
            PlaceId::host(),
            &connector(&places),
            remote.join("big.bin"),
            downloads.clone(),
        )
        .unwrap();
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    std::fs::remove_file(remote.join("big.bin")).unwrap();
    std::fs::create_dir(remote.join("big.bin")).unwrap();
    let daemon = Daemon::sessions(&host).await;
    let failed = recorder.settled(interrupted.id).await;

    assert!(
        matches!(failed.state, TransferState::Failed { .. }),
        "{failed:?}"
    );
    within(async {
        while !leftovers(&downloads, ".mango-download").is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_whose_name_was_taken_meanwhile_fails_and_leaves_no_temp() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let mac = folder(&host, "mac");
    let remote = folder(&host, "remote");
    std::fs::write(mac.join("big.bin"), pattern(8 * MIB, 6)).unwrap();
    let (cut, interruption) = interruption();
    let mut recorder = Recorder::with_cut(Some(cut));

    recorder
        .transfers
        .upload(
            PlaceId::host(),
            &connector(&places),
            vec![mac.join("big.bin")],
            remote.clone(),
        )
        .await;
    interruption.stop_daemon_mid_transfer(daemon).await;
    let interrupted = recorder
        .until(|dto| matches!(dto.state, TransferState::Interrupted { .. }))
        .await;
    std::fs::write(remote.join("big.bin"), b"someone else").unwrap();
    let daemon = Daemon::sessions(&host).await;
    let failed = recorder.settled(interrupted.id).await;

    assert!(
        matches!(failed.state, TransferState::Failed { .. }),
        "{failed:?}"
    );
    assert_eq!(
        std::fs::read(remote.join("big.bin")).unwrap(),
        b"someone else"
    );
    within(async {
        while !leftovers(&remote, ".mango-upload-").is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn kinds_tell_files_and_folders_apart_and_paths_that_cannot_be_checked_have_none() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let dir = folder(&host, "tree");
    let file = dir.join("main.rs");
    std::fs::write(&file, b"fn main() {}").unwrap();

    let kinds = file_browser::kinds(
        &connector(&places),
        vec![
            file.clone(),
            dir.clone(),
            dir.join("missing.rs"),
            file.join("inside"),
            dir.join("x".repeat(300)),
        ],
    )
    .await
    .unwrap();

    assert_eq!(
        kinds,
        [
            Some(EntryKindDto::File),
            Some(EntryKindDto::Directory),
            None,
            None,
            None
        ]
    );
    daemon.stop().await;
}
