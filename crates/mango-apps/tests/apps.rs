use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_apps::AppsService;
use mango_client::{Client, ClientError, Events, apps};
use mango_daemon::{Callers, DaemonConfig, Evidence, Services, serve_until};
use mango_protocol::apps::{
    AppDraft, AppFile, AppPatch, Apps, AppsError, AppsEvent, AppsRequest, AppsResponse,
    BackendState, BackendStatus,
};
use mango_protocol::bots::BotId;
use mango_protocol::session::{SessionId, SessionKey};
use mango_protocol::{MAX_FRAME_LENGTH, RequestError};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

#[derive(Clone)]
struct FakeIdentity;

impl IdentitySource for FakeIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1001),
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

struct KeyedCallers;

impl Callers for KeyedCallers {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, _key: &SessionKey) -> Option<SessionId> {
        Some(SessionId(9))
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "mango-apps-daemon-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

fn draft(slug: &str) -> AppDraft {
    AppDraft {
        slug: slug.to_owned(),
        name: "Notes".to_owned(),
        description: String::new(),
        icon: String::new(),
        entry: None,
        tags: Vec::new(),
        files: vec![AppFile {
            path: "index.html".to_owned(),
            content: b"<p>notes</p>".to_vec(),
        }],
        uploads: Vec::new(),
        background: false,
    }
}

type Daemon = JoinHandle<Result<(), mango_daemon::DaemonError>>;

async fn serve(dir: &TempDir) -> (PathBuf, oneshot::Sender<()>, Daemon) {
    let socket = dir.0.join("mango.sock");
    let services = Services::new()
        .with(AppsService::open(&dir.0.join("apps")).unwrap())
        .unwrap()
        .identify_with(KeyedCallers);
    let (shutdown, stopped) = oneshot::channel::<()>();
    let config = DaemonConfig {
        socket: socket.clone(),
        quic_port: None,
    };
    let daemon = tokio::spawn(serve_until(config, FakeIdentity, services, async {
        stopped.await.ok();
    }));
    for _ in 0..500 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    (socket, shutdown, daemon)
}

#[tokio::test]
async fn apps_flow_over_the_daemon_with_live_events_and_creator_checks() {
    let dir = TempDir::new();
    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (watching, mut events) = watcher
        .request_stream::<Apps>(AppsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watching, AppsResponse::Watching);

    let created = match owner
        .request::<Apps>(AppsRequest::Create {
            draft: draft("notes"),
            created_by_bot: None,
        })
        .await
        .unwrap()
    {
        AppsResponse::Manifest(manifest) => manifest,
        other => panic!("expected a manifest, got {other:?}"),
    };
    let next = tokio::time::timeout(Duration::from_secs(5), events.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(next, AppsEvent::Changed(created.clone()));

    match owner.request::<Apps>(AppsRequest::List).await.unwrap() {
        AppsResponse::Apps(apps) => assert_eq!(apps, std::slice::from_ref(&created)),
        other => panic!("expected apps, got {other:?}"),
    }
    owner
        .request::<Apps>(AppsRequest::KvSet {
            slug: "notes".to_owned(),
            key: "draft".to_owned(),
            value: "\"hello\"".to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(
        owner
            .request::<Apps>(AppsRequest::KvGet {
                slug: "notes".to_owned(),
                key: "draft".to_owned(),
            })
            .await
            .unwrap(),
        AppsResponse::Value(Some("\"hello\"".to_owned()))
    );

    let mut session = Client::connect_unix_as(&socket, Some(SessionKey("k".to_owned())))
        .await
        .unwrap();
    match session
        .request::<Apps>(AppsRequest::Create {
            draft: draft("forged"),
            created_by_bot: Some(BotId(3)),
        })
        .await
    {
        Err(ClientError::Failure(RequestError::Refused(reason))) => {
            assert_eq!(reason, "only agent 3 may create an app as itself");
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    let updated = session
        .request::<Apps>(AppsRequest::Update {
            slug: "notes".to_owned(),
            patch: AppPatch {
                name: Some("Journal".to_owned()),
                ..AppPatch::default()
            },
        })
        .await
        .unwrap();
    assert!(matches!(updated, AppsResponse::Manifest(ref manifest) if manifest.name == "Journal"));
    let next = tokio::time::timeout(Duration::from_secs(5), events.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(next, AppsEvent::Changed(ref manifest) if manifest.name == "Journal"));

    assert_eq!(
        owner
            .request::<Apps>(AppsRequest::Delete {
                slug: "notes".to_owned(),
            })
            .await
            .unwrap(),
        AppsResponse::Deleted
    );
    let next = tokio::time::timeout(Duration::from_secs(5), events.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        next,
        AppsEvent::Removed {
            slug: "notes".to_owned()
        }
    );
    drop(watcher);
    drop(owner);
    drop(session);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn bundles_larger_than_a_frame_upload_and_read_back_byte_for_byte() {
    let dir = TempDir::new();
    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut client = Client::connect_unix(&socket).await.unwrap();
    let video: Vec<u8> = (0..MAX_FRAME_LENGTH + 1024 * 1024 + 3)
        .map(|index| (index * 7 % 256) as u8)
        .collect();
    let script = "const big = 1;\n".repeat(6 * 1024 * 1024 / 15);
    let mut files = vec![
        AppFile {
            path: "index.html".to_owned(),
            content: b"<script src=app.js></script>".to_vec(),
        },
        AppFile {
            path: "app.js".to_owned(),
            content: script.clone().into_bytes(),
        },
        AppFile {
            path: "media/intro.mp4".to_owned(),
            content: video.clone(),
        },
    ];
    files.extend((0..400).map(|index| AppFile {
        path: format!("icons/i{index}.svg"),
        content: format!("<svg id='{index}'/>").into_bytes(),
    }));
    let created = apps::send(
        &mut client,
        AppsRequest::Create {
            draft: AppDraft {
                files,
                ..draft("cinema")
            },
            created_by_bot: None,
        },
    )
    .await
    .unwrap();
    let AppsResponse::Manifest(manifest) = created else {
        panic!("expected a manifest, got {created:?}");
    };
    assert_eq!(manifest.file_count, 403);
    assert!(manifest.total_bytes > (MAX_FRAME_LENGTH + 6 * 1024 * 1024) as u64);
    let chunk = Duration::from_secs(10);
    assert_eq!(
        apps::read_file(&mut client, "cinema", "media/intro.mp4", chunk)
            .await
            .unwrap(),
        AppsResponse::File(AppFile {
            path: "media/intro.mp4".to_owned(),
            content: video.clone(),
        })
    );
    let bigger: Vec<u8> = video.iter().rev().copied().chain([1, 2, 3]).collect();
    let updated = apps::send(
        &mut client,
        AppsRequest::Update {
            slug: "cinema".to_owned(),
            patch: AppPatch {
                files: vec![AppFile {
                    path: "media/outro.webm".to_owned(),
                    content: bigger.clone(),
                }],
                ..AppPatch::default()
            },
        },
    )
    .await
    .unwrap();
    assert!(matches!(updated, AppsResponse::Manifest(ref manifest) if manifest.file_count == 404));
    let AppsResponse::File(outro) =
        apps::read_file(&mut client, "cinema", "media/outro.webm", chunk)
            .await
            .unwrap()
    else {
        panic!("expected the outro");
    };
    assert_eq!(outro.content, bigger);
    match client
        .request::<Apps>(AppsRequest::File {
            slug: "cinema".to_owned(),
            path: "media/intro.mp4".to_owned(),
        })
        .await
        .unwrap()
    {
        AppsResponse::Error(AppsError::TooLarge(_)) => {}
        other => panic!("expected a ranged read hint, got {other:?}"),
    }
    let AppsResponse::App {
        files, contents, ..
    } = client
        .request::<Apps>(AppsRequest::Get {
            slug: "cinema".to_owned(),
            contents: true,
        })
        .await
        .unwrap()
    else {
        panic!("expected the app");
    };
    assert_eq!(files.len(), 404);
    assert_eq!(contents.len(), 402);
    assert!(
        contents
            .iter()
            .any(|file| file.path == "app.js" && file.content == script.as_bytes())
    );
    let refused = apps::send(
        &mut client,
        AppsRequest::Update {
            slug: "missing".to_owned(),
            patch: AppPatch {
                files: vec![AppFile {
                    path: "media/x.bin".to_owned(),
                    content: vec![0; 9 * 1024 * 1024],
                }],
                ..AppPatch::default()
            },
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        refused,
        AppsResponse::Error(AppsError::UnknownApp(_))
    ));
    assert_eq!(
        std::fs::read_dir(dir.0.join("apps/.uploads"))
            .unwrap()
            .count(),
        0
    );
    drop(client);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn uploads_of_a_closed_connection_are_discarded() {
    let dir = TempDir::new();
    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut client = Client::connect_unix(&socket).await.unwrap();
    let AppsResponse::Upload(upload) = client
        .request::<Apps>(AppsRequest::BeginUpload { size: 10 })
        .await
        .unwrap()
    else {
        panic!("expected an upload");
    };
    assert_eq!(
        client
            .request::<Apps>(AppsRequest::UploadChunk {
                upload: upload.clone(),
                offset: 0,
                data: b"half".to_vec(),
            })
            .await
            .unwrap(),
        AppsResponse::Accepted
    );
    let staged = dir.0.join("apps/.uploads").join(&upload);
    assert!(staged.exists());
    drop(client);
    for _ in 0..500 {
        if !staged.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!staged.exists());
    let mut other = Client::connect_unix(&socket).await.unwrap();
    let refused = other
        .request::<Apps>(AppsRequest::UploadChunk {
            upload,
            offset: 4,
            data: b"rest!!".to_vec(),
        })
        .await
        .unwrap();
    assert!(matches!(
        refused,
        AppsResponse::Error(AppsError::Invalid(_))
    ));
    drop(other);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
}

const BACKEND_MANIFEST: &str =
    "[package]\nname = \"feed\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[dependencies]\n";

fn backend_main(version: &str) -> String {
    r#"use std::io::{BufRead, Write};

const VERSION: &str = "@VERSION@";

fn field<'a>(line: &'a str, key: &str) -> &'a str {
    let start = line.find(key).map_or(line.len(), |at| at + key.len());
    let rest = &line[start..];
    let end = rest.find(|c: char| c == ',' || c == '}' || c == '"').unwrap_or(rest.len());
    &rest[..end]
}

fn main() {
    let mut out = std::io::stdout();
    writeln!(out, "{{\"event\":\"ready\",\"data\":{{\"pid\":{}}}}}", std::process::id()).unwrap();
    out.flush().unwrap();
    eprintln!("backend {VERSION} booted");
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        let id = field(&line, "\"id\":");
        let reply = match field(&line, "\"method\":\"") {
            "version" => format!("{{\"id\":{id},\"ok\":true,\"result\":\"{VERSION}\"}}"),
            "pid" => format!("{{\"id\":{id},\"ok\":true,\"result\":{}}}", std::process::id()),
            "spawn" => {
                let helper = std::process::Command::new("sleep").arg("300").spawn().unwrap();
                format!("{{\"id\":{id},\"ok\":true,\"result\":{}}}", helper.id())
            }
            "exit" => format!("{{\"id\":{id},\"ok\":true,\"result\":null}}"),
            "slug" => format!(
                "{{\"id\":{id},\"ok\":true,\"result\":\"{}\"}}",
                std::env::var("MANGO_APP_SLUG").unwrap_or_default()
            ),
            other => format!("{{\"id\":{id},\"ok\":false,\"error\":\"unknown method {other}\"}}"),
        };
        writeln!(out, "{reply}").unwrap();
        out.flush().unwrap();
        if field(&line, "\"method\":\"") == "exit" {
            std::process::exit(0);
        }
    }
}
"#
    .replace("@VERSION@", version)
}

fn text_file(path: &str, content: &str) -> AppFile {
    AppFile {
        path: path.to_owned(),
        content: content.as_bytes().to_vec(),
    }
}

async fn next_status(
    events: &mut Events<'_, Apps>,
    pushed: &mut Vec<(String, String)>,
) -> BackendStatus {
    loop {
        let event = tokio::time::timeout(Duration::from_secs(300), events.next())
            .await
            .expect("no backend status within 300 s")
            .unwrap()
            .unwrap();
        match event {
            AppsEvent::BackendStatus { slug, status } if slug == "feed" => return status,
            AppsEvent::BackendEvent { slug, event, data } if slug == "feed" => {
                pushed.push((event, data));
            }
            _ => {}
        }
    }
}

async fn call(client: &mut Client, method: &str) -> Result<String, AppsError> {
    match client
        .request::<Apps>(AppsRequest::BackendCall {
            slug: "feed".to_owned(),
            method: method.to_owned(),
            params: "{}".to_owned(),
        })
        .await
        .unwrap()
    {
        AppsResponse::BackendResult(result) => Ok(result),
        AppsResponse::Error(error) => Err(error),
        other => panic!("expected a backend result, got {other:?}"),
    }
}

async fn update(client: &mut Client, files: Vec<AppFile>, background: Option<bool>) {
    let response = client
        .request::<Apps>(AppsRequest::Update {
            slug: "feed".to_owned(),
            patch: AppPatch {
                files,
                background,
                ..AppPatch::default()
            },
        })
        .await
        .unwrap();
    assert!(
        matches!(response, AppsResponse::Manifest(_)),
        "{response:?}"
    );
}

fn alive(pid: i32) -> bool {
    rustix::process::test_kill_process(rustix::process::Pid::from_raw(pid).unwrap()).is_ok()
}

async fn reaped(pid: i32) -> bool {
    for _ in 0..500 {
        if !alive(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread")]
async fn a_rust_backend_builds_answers_pushes_rebuilds_and_dies_with_its_app() {
    let dir = TempDir::new();
    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (_, mut events) = watcher
        .request_stream::<Apps>(AppsRequest::Watch)
        .await
        .unwrap();
    let mut pushed = Vec::new();
    let app = dir.0.join("apps/feed");

    let created = owner
        .request::<Apps>(AppsRequest::Create {
            draft: AppDraft {
                files: vec![
                    text_file("index.html", "<p>feed</p>"),
                    text_file("backend/Cargo.toml", BACKEND_MANIFEST),
                    text_file("backend/src/main.rs", &backend_main("v1")),
                ],
                ..draft("feed")
            },
            created_by_bot: None,
        })
        .await
        .unwrap();
    assert!(
        matches!(created, AppsResponse::Manifest(ref manifest) if manifest.has_backend && !manifest.background)
    );
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Building
    );
    let built = next_status(&mut events, &mut pushed).await;
    assert_eq!(built.state, BackendState::Stopped, "{built:?}");
    assert_eq!(call(&mut owner, "version").await, Ok("\"v1\"".to_owned()));
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Running
    );
    assert_eq!(call(&mut owner, "slug").await, Ok("\"feed\"".to_owned()));
    assert_eq!(
        call(&mut owner, "nope").await,
        Err(AppsError::Backend("unknown method nope".to_owned()))
    );
    let first: i32 = call(&mut owner, "pid").await.unwrap().parse().unwrap();
    assert!(alive(first));
    while pushed.is_empty() {
        let event = tokio::time::timeout(Duration::from_secs(10), events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let AppsEvent::BackendEvent { slug, event, data } = event {
            assert_eq!(slug, "feed");
            pushed.push((event, data));
        }
    }
    assert_eq!(
        pushed[0],
        ("ready".to_owned(), format!("{{\"pid\":{first}}}"))
    );
    match owner
        .request::<Apps>(AppsRequest::BackendLogs {
            slug: "feed".to_owned(),
        })
        .await
        .unwrap()
    {
        AppsResponse::BackendLogs { runtime, .. } => {
            assert!(runtime.contains("backend v1 booted"), "{runtime}")
        }
        other => panic!("expected logs, got {other:?}"),
    }

    let binary_time = std::fs::metadata(app.join("backend-bin"))
        .unwrap()
        .modified()
        .unwrap();
    update(
        &mut owner,
        vec![text_file("index.html", "<p>feed 2</p>")],
        None,
    )
    .await;
    assert_eq!(call(&mut owner, "pid").await, Ok(first.to_string()));
    assert_eq!(
        std::fs::metadata(app.join("backend-bin"))
            .unwrap()
            .modified()
            .unwrap(),
        binary_time
    );

    update(
        &mut owner,
        vec![text_file("backend/src/main.rs", &backend_main("v2"))],
        None,
    )
    .await;
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Building
    );
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Stopped
    );
    assert!(!alive(first));
    assert_eq!(call(&mut owner, "version").await, Ok("\"v2\"".to_owned()));
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Running
    );
    let helper: i32 = call(&mut owner, "spawn").await.unwrap().parse().unwrap();
    assert!(alive(helper));
    assert_eq!(call(&mut owner, "exit").await, Ok("null".to_owned()));
    let exited = next_status(&mut events, &mut pushed).await;
    assert_eq!(exited.state, BackendState::Stopped, "{exited:?}");
    assert!(reaped(helper).await);

    update(
        &mut owner,
        vec![text_file(
            "backend/src/main.rs",
            "fn main() { let x: u8 = \"no\"; }",
        )],
        None,
    )
    .await;
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Building
    );
    let failed = next_status(&mut events, &mut pushed).await;
    assert_eq!(failed.state, BackendState::Failed);
    assert!(failed.error.unwrap().starts_with("cargo build failed"));
    match owner
        .request::<Apps>(AppsRequest::BackendLogs {
            slug: "feed".to_owned(),
        })
        .await
        .unwrap()
    {
        AppsResponse::BackendLogs { build, .. } => {
            assert!(build.contains("mismatched types"), "{build}")
        }
        other => panic!("expected logs, got {other:?}"),
    }
    assert!(matches!(
        call(&mut owner, "version").await,
        Err(AppsError::Backend(_))
    ));

    update(
        &mut owner,
        vec![text_file("backend/src/main.rs", &backend_main("v3"))],
        Some(true),
    )
    .await;
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Building
    );
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Running
    );
    let background: i32 = call(&mut owner, "pid").await.unwrap().parse().unwrap();
    assert_eq!(call(&mut owner, "version").await, Ok("\"v3\"".to_owned()));
    assert!(alive(background));

    assert_eq!(
        owner
            .request::<Apps>(AppsRequest::Delete {
                slug: "feed".to_owned(),
            })
            .await
            .unwrap(),
        AppsResponse::Deleted
    );
    assert!(!alive(background));
    assert!(!app.exists());
    assert_eq!(
        owner
            .request::<Apps>(AppsRequest::BackendStatus {
                slug: "feed".to_owned(),
            })
            .await
            .unwrap(),
        AppsResponse::Error(AppsError::UnknownApp("feed".to_owned()))
    );
    drop(watcher);
    drop(owner);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_background_backend_stops_with_the_daemon_and_resumes_without_rebuilding() {
    let dir = TempDir::new();
    let app = dir.0.join("apps/feed");
    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (_, mut events) = watcher
        .request_stream::<Apps>(AppsRequest::Watch)
        .await
        .unwrap();
    let mut pushed = Vec::new();
    owner
        .request::<Apps>(AppsRequest::Create {
            draft: AppDraft {
                files: vec![
                    text_file("index.html", "<p>feed</p>"),
                    text_file("backend/Cargo.toml", BACKEND_MANIFEST),
                    text_file("backend/src/main.rs", &backend_main("v1")),
                ],
                background: true,
                ..draft("feed")
            },
            created_by_bot: None,
        })
        .await
        .unwrap();
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Building
    );
    assert_eq!(
        next_status(&mut events, &mut pushed).await.state,
        BackendState::Running
    );
    let before: i32 = call(&mut owner, "pid").await.unwrap().parse().unwrap();
    let binary_time = std::fs::metadata(app.join("backend-bin"))
        .unwrap()
        .modified()
        .unwrap();
    drop(watcher);
    drop(owner);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
    assert!(reaped(before).await);

    let (socket, shutdown, daemon) = serve(&dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    assert_eq!(call(&mut owner, "version").await, Ok("\"v1\"".to_owned()));
    let after: i32 = call(&mut owner, "pid").await.unwrap().parse().unwrap();
    assert_ne!(after, before);
    assert_eq!(
        owner
            .request::<Apps>(AppsRequest::BackendStatus {
                slug: "feed".to_owned(),
            })
            .await
            .map(|response| match response {
                AppsResponse::BackendStatus(status) => status.state,
                other => panic!("expected a status, got {other:?}"),
            })
            .unwrap(),
        BackendState::Running
    );
    assert_eq!(
        std::fs::metadata(app.join("backend-bin"))
            .unwrap()
            .modified()
            .unwrap(),
        binary_time
    );
    drop(owner);
    shutdown.send(()).unwrap();
    daemon.await.unwrap().unwrap();
    assert!(reaped(after).await);
}
