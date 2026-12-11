use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_apps::AppsService;
use mango_client::{Client, ClientError};
use mango_daemon::{Callers, DaemonConfig, Evidence, Services, serve_until};
use mango_protocol::RequestError;
use mango_protocol::apps::{
    AppDraft, AppFile, AppPatch, Apps, AppsEvent, AppsRequest, AppsResponse,
};
use mango_protocol::bots::BotId;
use mango_protocol::session::{SessionId, SessionKey};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::sync::oneshot;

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
    }
}

#[tokio::test]
async fn apps_flow_over_the_daemon_with_live_events_and_creator_checks() {
    let dir = TempDir::new();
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
