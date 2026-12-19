use std::collections::BTreeMap;
use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, DaemonError, Evidence, Services, serve_until};
use mango_design::{
    AssetInfo, BranchSpec, CommentAuthor, CommentStatus, Design, DesignComment, DesignError,
    DesignEvent, DesignRequest, DesignResponse, DesignService, Journey, JourneyPatch, JourneySpec,
    NewComment, NodeKind, NodeSpec, Pin, Platform, ScreenSpec, Theme, VariantSpec, VariantSpecs,
};
use mango_protocol::session::{SessionId, SessionKey};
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
        Some(SessionId(7))
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "mango-design-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

struct Daemon {
    client: Client,
    socket: PathBuf,
    shutdown: oneshot::Sender<()>,
    task: JoinHandle<Result<(), DaemonError>>,
    dir: TempDir,
}

impl Daemon {
    async fn start_in(dir: TempDir) -> Self {
        let socket = dir.path().join("mango.sock");
        let services = Services::new()
            .with(DesignService::open(&dir.path().join("design")))
            .unwrap()
            .identify_with(KeyedCallers);
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: Some(
                UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
                    .unwrap()
                    .local_addr()
                    .unwrap()
                    .port(),
            ),
        };
        let task = tokio::spawn(serve_until(config, FakeIdentity, services, async {
            stopped.await.unwrap();
        }));
        for _ in 0..500 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let client = Client::connect_unix(&socket).await.unwrap();
        Self {
            client,
            socket,
            shutdown,
            task,
            dir,
        }
    }

    async fn start() -> Self {
        Self::start_in(TempDir::new()).await
    }

    async fn stop(self) -> TempDir {
        drop(self.client);
        self.shutdown.send(()).unwrap();
        self.task.await.unwrap().unwrap();
        self.dir
    }

    async fn ask(&mut self, request: DesignRequest) -> DesignResponse {
        self.client.request::<Design>(request).await.unwrap()
    }

    async fn agent(&self) -> Client {
        Client::connect_unix_as(&self.socket, Some(SessionKey("s".to_owned())))
            .await
            .unwrap()
    }

    async fn put(&mut self, bytes: Vec<u8>) -> AssetInfo {
        match self.ask(DesignRequest::PutAsset { bytes }).await {
            DesignResponse::Asset(asset) => asset,
            other => panic!("{other:?}"),
        }
    }

    async fn journey(&mut self, request: DesignRequest) -> Journey {
        match self.ask(request).await {
            DesignResponse::Journey(journey) => journey,
            other => panic!("{other:?}"),
        }
    }

    async fn comment(&mut self, request: DesignRequest) -> DesignComment {
        match self.ask(request).await {
            DesignResponse::Comment(comment) => comment,
            other => panic!("{other:?}"),
        }
    }
}

fn png(width: u32, height: u32, salt: u8) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0, salt]);
    bytes
}

fn variant(asset: &AssetInfo) -> Option<VariantSpec> {
    Some(VariantSpec {
        asset: asset.id.clone(),
        provenance: None,
    })
}

fn node(id: &str, kind: NodeKind, screen: Option<&str>) -> NodeSpec {
    NodeSpec {
        id: id.to_owned(),
        kind,
        title: id.to_owned(),
        subtitle: None,
        x: None,
        y: None,
        width: None,
        height: None,
        state: None,
        screen: screen.map(str::to_owned),
        next_label: Some("Next".to_owned()),
    }
}

async fn seed(daemon: &mut Daemon) -> (Journey, AssetInfo, AssetInfo) {
    let light = daemon.put(png(390, 844, 1)).await;
    let dark = daemon.put(png(390, 844, 2)).await;
    let spec = JourneySpec {
        title: "Sign in".to_owned(),
        subtitle: Some("iOS".to_owned()),
        platform: None,
        author_bot_id: Some(7),
        author_place: None,
        screens: BTreeMap::from([
            (
                "welcome".to_owned(),
                ScreenSpec {
                    title: "Welcome".to_owned(),
                    platform: None,
                    historical: false,
                    version_label: None,
                    variants: VariantSpecs {
                        light: variant(&light),
                        dark: variant(&dark),
                    },
                },
            ),
            (
                "error".to_owned(),
                ScreenSpec {
                    title: "Error".to_owned(),
                    platform: None,
                    historical: false,
                    version_label: None,
                    variants: VariantSpecs {
                        light: variant(&light),
                        dark: None,
                    },
                },
            ),
        ]),
        nodes: vec![
            node("welcome", NodeKind::Screen, Some("welcome")),
            node("method", NodeKind::Decision, None),
        ],
        edges: None,
        branches: vec![BranchSpec {
            id: "auth".to_owned(),
            from: "welcome".to_owned(),
            title: "Auth states".to_owned(),
            action: "Auth states".to_owned(),
            hotspot: None,
            bounds: None,
            nodes: vec![node("error", NodeKind::Screen, Some("error"))],
            edges: None,
            cols: None,
        }],
    };
    let journey = daemon.journey(DesignRequest::CreateJourney(spec)).await;
    (journey, light, dark)
}

fn owner_comment(targets: &[&str], pin: Option<Pin>) -> NewComment {
    NewComment {
        target_node_ids: targets.iter().map(|id| (*id).to_owned()).collect(),
        pin,
        theme: None,
        author: CommentAuthor::Owner,
        author_bot_id: None,
        body: "Make the button larger".to_owned(),
    }
}

#[tokio::test]
async fn journeys_are_laid_out_from_real_captures_and_survive_restarts() {
    let mut daemon = Daemon::start().await;
    let (journey, light, dark) = seed(&mut daemon).await;
    assert_eq!(
        (light.width, light.height, light.mime.as_str()),
        (390, 844, "image/png")
    );
    assert_eq!(light.id.len(), 64);
    assert_ne!(light.id, dark.id);
    assert_eq!(journey.platform, Platform::Mobile);
    assert_eq!(journey.author_bot_id, Some(7));
    let welcome = &journey.screens["welcome"];
    assert_eq!(welcome.variants.light.as_ref().unwrap().sha256, light.id);
    assert_eq!(welcome.variants.dark.as_ref().unwrap().asset_id, dark.id);
    assert!(journey.screens["error"].variants.dark.is_none());
    assert_eq!(journey.graph.nodes[0].width, 200.0);
    assert_eq!(journey.graph.edges[0].label.as_deref(), Some("Next"));
    assert_eq!(journey.branches[0].nodes[0].id, "error");
    match daemon.ask(DesignRequest::ListJourneys).await {
        DesignResponse::Journeys(list) => {
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].screen_count, 2);
            assert_eq!(list[0].title, "Sign in");
        }
        other => panic!("{other:?}"),
    }
    let dir = daemon.stop().await;
    let mut daemon = Daemon::start_in(dir).await;
    let again = daemon.journey(DesignRequest::GetJourney(journey.id)).await;
    assert_eq!(again, journey);
    daemon.stop().await;
}

#[tokio::test]
async fn updates_relayout_and_delete_forgets_the_journey() {
    let mut daemon = Daemon::start().await;
    let (journey, _, _) = seed(&mut daemon).await;
    let wide = daemon.put(png(1440, 900, 3)).await;
    let mut screens = BTreeMap::new();
    screens.insert(
        "welcome".to_owned(),
        ScreenSpec {
            title: "Welcome v2".to_owned(),
            platform: Some(Platform::DesktopWeb),
            historical: false,
            version_label: None,
            variants: VariantSpecs {
                light: variant(&wide),
                dark: variant(&wide),
            },
        },
    );
    let updated = daemon
        .journey(DesignRequest::UpdateJourney {
            journey: journey.id,
            patch: JourneyPatch {
                title: Some("Sign in v2".to_owned()),
                screens: Some(screens),
                author_bot_id: Some(9),
                ..JourneyPatch::default()
            },
        })
        .await;
    assert_eq!(updated.title, "Sign in v2");
    assert_eq!(updated.author_bot_id, Some(9));
    assert_eq!(updated.created_at_ms, journey.created_at_ms);
    assert_eq!(updated.graph.nodes[0].width, 440.0);
    assert_eq!(
        updated.screens["welcome"]
            .variants
            .light
            .as_ref()
            .unwrap()
            .width,
        1440
    );
    assert_eq!(
        daemon.ask(DesignRequest::DeleteJourney(journey.id)).await,
        DesignResponse::Done
    );
    assert_eq!(
        daemon.ask(DesignRequest::GetJourney(journey.id)).await,
        DesignResponse::Error(DesignError::UnknownJourney(journey.id))
    );
    daemon.stop().await;
}

#[tokio::test]
async fn assets_are_served_only_to_the_journey_that_uses_them() {
    let mut daemon = Daemon::start().await;
    let (journey, light, _) = seed(&mut daemon).await;
    match daemon
        .ask(DesignRequest::GetAsset {
            journey: journey.id,
            asset: light.id.clone(),
        })
        .await
    {
        DesignResponse::AssetData(data) => {
            assert_eq!(data.bytes, png(390, 844, 1));
            assert_eq!(data.asset, light);
        }
        other => panic!("{other:?}"),
    }
    let stranger = daemon.put(png(10, 10, 9)).await;
    for asset in [
        "../../journeys.sqlite3".to_owned(),
        "..%2f..%2fjourneys.sqlite3".to_owned(),
        light.id.to_uppercase(),
        stranger.id.clone(),
    ] {
        assert_eq!(
            daemon
                .ask(DesignRequest::GetAsset {
                    journey: journey.id,
                    asset: asset.clone(),
                })
                .await,
            DesignResponse::Error(DesignError::UnknownAsset(asset))
        );
    }
    assert!(matches!(
        daemon
            .ask(DesignRequest::PutAsset {
                bytes: b"<svg/>".to_vec()
            })
            .await,
        DesignResponse::Error(DesignError::Invalid(_))
    ));
    daemon.stop().await;
}

#[tokio::test]
async fn pinned_and_bulk_comments_are_persisted_replied_and_resolved() {
    let mut daemon = Daemon::start().await;
    let (journey, _, _) = seed(&mut daemon).await;
    let pin = Pin {
        node_id: "welcome".to_owned(),
        x_pct: 42.5,
        y_pct: 80.0,
        theme: Theme::Dark,
    };
    let pinned = daemon
        .comment(DesignRequest::AddComment {
            journey: journey.id,
            comment: owner_comment(&["welcome"], Some(pin.clone())),
        })
        .await;
    assert_eq!(pinned.number, 1);
    assert_eq!(pinned.theme, Some(Theme::Dark));
    assert_eq!(pinned.pin, Some(pin));
    assert_eq!(pinned.status, CommentStatus::Open);
    let bulk = daemon
        .comment(DesignRequest::AddComment {
            journey: journey.id,
            comment: owner_comment(&["welcome", "error", "welcome"], None),
        })
        .await;
    assert_eq!(bulk.number, 2);
    assert_eq!(bulk.target_node_ids, vec!["welcome", "error"]);
    assert_eq!(bulk.theme, None);
    let delivered = daemon
        .comment(DesignRequest::MarkDelivered {
            journey: journey.id,
            comment: bulk.id,
        })
        .await;
    assert!(delivered.delivered_at_ms.is_some());
    let mut agent = daemon.agent().await;
    let posing = agent
        .request::<Design>(DesignRequest::ReplyComment {
            journey: journey.id,
            comment: bulk.id,
            author: CommentAuthor::Agent,
            author_bot_id: Some(7),
            body: "Done, re-captured".to_owned(),
        })
        .await;
    assert!(posing.is_err(), "{posing:?}");
    let replied = match agent
        .request::<Design>(DesignRequest::ReplyComment {
            journey: journey.id,
            comment: bulk.id,
            author: CommentAuthor::Agent,
            author_bot_id: None,
            body: "Done, re-captured".to_owned(),
        })
        .await
        .unwrap()
    {
        DesignResponse::Comment(comment) => comment,
        other => panic!("{other:?}"),
    };
    assert_eq!(replied.replies[0].author, CommentAuthor::Agent);
    assert_eq!(replied.replies[0].author_bot_id, None);
    let resolved = match agent
        .request::<Design>(DesignRequest::ResolveComment {
            journey: journey.id,
            comment: bulk.id,
            resolved: true,
        })
        .await
        .unwrap()
    {
        DesignResponse::Comment(comment) => comment,
        other => panic!("{other:?}"),
    };
    assert_eq!(resolved.status, CommentStatus::Resolved);
    match daemon.ask(DesignRequest::ListJourneys).await {
        DesignResponse::Journeys(list) => assert_eq!(list[0].open_comments, 1),
        other => panic!("{other:?}"),
    }
    match daemon.ask(DesignRequest::ListComments(journey.id)).await {
        DesignResponse::Comments(comments) => {
            assert_eq!(comments.len(), 2);
            assert_eq!(comments[1], resolved);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        daemon
            .ask(DesignRequest::DeleteComment {
                journey: journey.id,
                comment: pinned.id,
            })
            .await,
        DesignResponse::Done
    );
    daemon.stop().await;
}

#[tokio::test]
async fn bulk_comments_keep_the_theme_they_were_saved_in_across_restarts() {
    let mut daemon = Daemon::start().await;
    let (journey, _, _) = seed(&mut daemon).await;
    let bulk = daemon
        .comment(DesignRequest::AddComment {
            journey: journey.id,
            comment: NewComment {
                theme: Some(Theme::Dark),
                ..owner_comment(&["welcome", "error"], None)
            },
        })
        .await;
    assert_eq!(bulk.theme, Some(Theme::Dark));
    let pinned = daemon
        .comment(DesignRequest::AddComment {
            journey: journey.id,
            comment: NewComment {
                theme: Some(Theme::Light),
                ..owner_comment(
                    &["welcome"],
                    Some(Pin {
                        node_id: "welcome".to_owned(),
                        x_pct: 10.0,
                        y_pct: 20.0,
                        theme: Theme::Dark,
                    }),
                )
            },
        })
        .await;
    assert_eq!(pinned.theme, Some(Theme::Dark));
    let dir = daemon.stop().await;
    let mut daemon = Daemon::start_in(dir).await;
    match daemon.ask(DesignRequest::ListComments(journey.id)).await {
        DesignResponse::Comments(comments) => assert_eq!(comments, vec![bulk, pinned]),
        other => panic!("{other:?}"),
    }
    daemon.stop().await;
}

#[test]
fn comments_saved_before_themes_were_kept_load_without_one() {
    let legacy = serde_json::json!({
        "id": 1,
        "journeyId": 1,
        "number": 1,
        "targetNodeIds": ["welcome", "error"],
        "pin": null,
        "author": "owner",
        "authorBotId": null,
        "body": "Tighten spacing",
        "status": "open",
        "replies": [],
        "deliveredAtMs": null,
        "createdAtMs": 1,
        "updatedAtMs": 1,
    });
    let comment: DesignComment = serde_json::from_value(legacy).unwrap();
    assert_eq!(comment.theme, None);
    let new: NewComment = serde_json::from_value(serde_json::json!({
        "targetNodeIds": ["welcome"],
        "body": "Tighten spacing",
    }))
    .unwrap();
    assert_eq!(new.theme, None);
}

#[tokio::test]
async fn comments_must_point_at_real_frames_and_agents_cannot_speak_for_the_owner() {
    let mut daemon = Daemon::start().await;
    let (journey, _, _) = seed(&mut daemon).await;
    for comment in [
        owner_comment(&["ghost"], None),
        owner_comment(&[], None),
        owner_comment(
            &["welcome"],
            Some(Pin {
                node_id: "welcome".to_owned(),
                x_pct: 120.0,
                y_pct: 10.0,
                theme: Theme::Light,
            }),
        ),
        owner_comment(
            &["welcome"],
            Some(Pin {
                node_id: "error".to_owned(),
                x_pct: 10.0,
                y_pct: 10.0,
                theme: Theme::Light,
            }),
        ),
        NewComment {
            body: "  ".to_owned(),
            ..owner_comment(&["welcome"], None)
        },
    ] {
        assert!(matches!(
            daemon
                .ask(DesignRequest::AddComment {
                    journey: journey.id,
                    comment,
                })
                .await,
            DesignResponse::Error(DesignError::Invalid(_))
        ));
    }
    let mut agent = daemon.agent().await;
    let refused = agent
        .request::<Design>(DesignRequest::AddComment {
            journey: journey.id,
            comment: owner_comment(&["welcome"], None),
        })
        .await;
    assert!(refused.is_err(), "{refused:?}");
    daemon.stop().await;
}

#[tokio::test]
async fn watchers_hear_journey_and_comment_events() {
    let mut daemon = Daemon::start().await;
    let (journey, _, _) = seed(&mut daemon).await;
    let mut watcher = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut events) = watcher
        .request_stream::<Design>(DesignRequest::Watch(Some(journey.id)))
        .await
        .unwrap();
    assert_eq!(response, DesignResponse::Done);
    let added = daemon
        .comment(DesignRequest::AddComment {
            journey: journey.id,
            comment: owner_comment(&["welcome"], None),
        })
        .await;
    assert_eq!(
        events.next().await.unwrap().unwrap(),
        DesignEvent::CommentAdded(added.clone())
    );
    match events.next().await.unwrap().unwrap() {
        DesignEvent::JourneyUpdated(summary) => assert_eq!(summary.open_comments, 1),
        other => panic!("{other:?}"),
    }
    daemon
        .ask(DesignRequest::ResolveComment {
            journey: journey.id,
            comment: added.id,
            resolved: true,
        })
        .await;
    assert!(
        matches!(events.next().await.unwrap().unwrap(), DesignEvent::CommentResolved(ref c) if c.id == added.id)
    );
    assert!(matches!(
        events.next().await.unwrap().unwrap(),
        DesignEvent::JourneyUpdated(_)
    ));
    daemon.ask(DesignRequest::DeleteJourney(journey.id)).await;
    assert_eq!(
        events.next().await.unwrap().unwrap(),
        DesignEvent::JourneyDeleted(journey.id)
    );
    drop(watcher);
    daemon.stop().await;
}
