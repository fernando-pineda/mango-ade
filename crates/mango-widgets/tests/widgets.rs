use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use mango_client::{Client, ClientError};
use mango_daemon::{Callers, DaemonConfig, Evidence, Services, serve_until};
use mango_protocol::RequestError;
use mango_protocol::bots::BotId;
use mango_protocol::session::{SessionId, SessionKey};
use mango_protocol::widgets::{
    Widget, Widgets, WidgetsError, WidgetsEvent, WidgetsRequest, WidgetsResponse,
};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use mango_widgets::{Fetched, Resolver, Scope, WidgetsService, apply, parse_action, render};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const EXAMPLES: &str = include_str!("../fixtures/examples.json");
const CASES: &str = include_str!("../fixtures/eval-cases.json");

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

struct OwnerCallers;

impl Callers for OwnerCallers {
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
            "mango-widgets-{}-{}",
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

#[derive(Clone, Default)]
struct FakeResolver {
    calls: Arc<AtomicUsize>,
}

impl Resolver for FakeResolver {
    fn app_backend<'a>(&'a self, slug: &'a str, method: &'a str, params: String) -> Fetched<'a> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
        Box::pin(async move {
            if slug == "broken" {
                return Err("backend crashed".to_owned());
            }
            if slug == "steady" {
                return Ok(json!({ "result": { "total": 7 } }).to_string());
            }
            Ok(json!({ "result": { "slug": slug, "method": method, "params": params, "call": call } })
                .to_string())
        })
    }

    fn secret<'a>(&'a self, name: &'a str) -> Fetched<'a> {
        Box::pin(async move { Ok(format!("Bearer secret-of-{name}")) })
    }
}

type Daemon = JoinHandle<Result<(), mango_daemon::DaemonError>>;

async fn serve(service: WidgetsService, dir: &TempDir) -> (PathBuf, oneshot::Sender<()>, Daemon) {
    let socket = dir.0.join("mango.sock");
    let services = Services::new()
        .with(service)
        .unwrap()
        .identify_with(OwnerCallers);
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

fn example(name: &str) -> Value {
    serde_json::from_str::<Value>(EXAMPLES).unwrap()[name].clone()
}

async fn ask(client: &mut Client, request: WidgetsRequest) -> WidgetsResponse {
    client.request::<Widgets>(request).await.unwrap()
}

fn widget(response: WidgetsResponse) -> Widget {
    match response {
        WidgetsResponse::Widget(widget) => widget,
        other => panic!("expected a widget, got {other:?}"),
    }
}

fn spec(widget: &Widget) -> Value {
    serde_json::from_str(&widget.spec).unwrap()
}

#[test]
fn every_example_widget_validates() {
    let examples: Value = serde_json::from_str(EXAMPLES).unwrap();
    let examples = examples.as_object().unwrap();
    assert_eq!(examples.len(), 5);
    for (name, spec) in examples {
        mango_widgets::parse_spec(spec).unwrap_or_else(|error| panic!("{name}: {error}"));
    }
}

#[test]
fn templates_and_actions_match_the_shared_cases() {
    let cases: Value = serde_json::from_str(CASES).unwrap();
    for case in cases["render"].as_array().unwrap() {
        let scope = Scope {
            state: &case["state"],
            data: &case["data"],
            item: case.get("item"),
            index: case["index"].as_u64().map(|index| index as usize),
        };
        assert_eq!(
            render(case["template"].as_str().unwrap(), &scope),
            case["expect"].as_str().unwrap(),
            "{case}"
        );
    }
    for case in cases["apply"].as_array().unwrap() {
        let mut state = case["state"].clone();
        let action = parse_action(&case["action"].to_string()).unwrap();
        match apply(&mut state, &action) {
            Ok(_) => assert_eq!(state, case["expect"], "{case}"),
            Err(error) => assert!(case["error"].as_bool().unwrap_or(false), "{case}: {error}"),
        }
    }
}

#[tokio::test]
async fn widgets_flow_over_the_daemon_with_live_events_and_persistence() {
    let dir = TempDir::new();
    let root = dir.0.join("widgets");
    let (socket, shutdown, daemon) = serve(WidgetsService::open(&root).unwrap(), &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (watching, mut events) = watcher
        .request_stream::<Widgets>(WidgetsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watching, WidgetsResponse::Watching);

    let created = widget(
        ask(
            &mut owner,
            WidgetsRequest::Create {
                slug: "pickleball".to_owned(),
                spec: example("pickleball").to_string(),
                created_by_bot: None,
            },
        )
        .await,
    );
    assert_eq!(created.revision, 1);
    assert_eq!(spec(&created)["data"], json!({}));
    assert!(
        matches!(events.next().await, Some(Ok(WidgetsEvent::Created(ref w))) if w.slug == "pickleball")
    );

    let scored = widget(
        ask(
            &mut owner,
            WidgetsRequest::ApplyAction {
                slug: "pickleball".to_owned(),
                action: json!({ "type": "increment", "path": "home" }).to_string(),
            },
        )
        .await,
    );
    assert_eq!(spec(&scored)["state"], json!({ "home": 5, "away": 2 }));
    assert_eq!(scored.revision, 2);
    assert!(
        matches!(events.next().await, Some(Ok(WidgetsEvent::DataChanged(ref w))) if w.revision == 2)
    );

    let floored = widget(
        ask(
            &mut owner,
            WidgetsRequest::ApplyAction {
                slug: "pickleball".to_owned(),
                action: json!({ "type": "set_state", "path": "away", "value": 0 }).to_string(),
            },
        )
        .await,
    );
    assert_eq!(spec(&floored)["state"]["away"], json!(0));
    events.next().await.unwrap().unwrap();

    let linked = widget(
        ask(
            &mut owner,
            WidgetsRequest::ApplyAction {
                slug: "pickleball".to_owned(),
                action: json!({ "type": "open_url", "url": "https://example.com" }).to_string(),
            },
        )
        .await,
    );
    assert_eq!(linked.revision, 3);

    let renamed = widget(
        ask(
            &mut owner,
            WidgetsRequest::Update {
                slug: "pickleball".to_owned(),
                patch: json!({ "title": "Court 2", "url": null }).to_string(),
            },
        )
        .await,
    );
    assert_eq!(spec(&renamed)["title"], "Court 2");
    assert_eq!(spec(&renamed)["state"]["home"], 5);
    assert!(matches!(
        events.next().await,
        Some(Ok(WidgetsEvent::Updated(_)))
    ));

    let merged = widget(
        ask(
            &mut owner,
            WidgetsRequest::SetData {
                slug: "pickleball".to_owned(),
                data: json!({ "court": 2 }).to_string(),
                merge: true,
            },
        )
        .await,
    );
    assert_eq!(spec(&merged)["data"], json!({ "court": 2 }));
    let replaced = widget(
        ask(
            &mut owner,
            WidgetsRequest::SetData {
                slug: "pickleball".to_owned(),
                data: json!({ "venue": "Club" }).to_string(),
                merge: false,
            },
        )
        .await,
    );
    assert_eq!(spec(&replaced)["data"], json!({ "venue": "Club" }));

    for (request, expected) in [
        (
            WidgetsRequest::Create {
                slug: "pickleball".to_owned(),
                spec: example("pickleball").to_string(),
                created_by_bot: None,
            },
            WidgetsError::WidgetExists("pickleball".to_owned()),
        ),
        (
            WidgetsRequest::Get {
                slug: "../etc".to_owned(),
            },
            WidgetsError::InvalidSlug("../etc".to_owned()),
        ),
        (
            WidgetsRequest::Get {
                slug: "missing".to_owned(),
            },
            WidgetsError::UnknownWidget("missing".to_owned()),
        ),
    ] {
        assert_eq!(
            ask(&mut owner, request).await,
            WidgetsResponse::Error(expected)
        );
    }
    let bad = ask(
        &mut owner,
        WidgetsRequest::ApplyAction {
            slug: "pickleball".to_owned(),
            action: json!({ "type": "open_url", "url": "javascript:alert(1)" }).to_string(),
        },
    )
    .await;
    assert!(
        matches!(bad, WidgetsResponse::Error(WidgetsError::Invalid(_))),
        "{bad:?}"
    );

    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();

    let reopened = WidgetsService::open(&root).unwrap();
    let (socket, shutdown, daemon) = serve(reopened, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let WidgetsResponse::Widgets(listed) = ask(&mut owner, WidgetsRequest::List).await else {
        panic!("expected widgets");
    };
    assert_eq!(listed.len(), 1);
    assert_eq!(spec(&listed[0])["state"]["home"], 5);
    assert_eq!(listed[0].revision, replaced.revision);
    assert_eq!(
        ask(
            &mut owner,
            WidgetsRequest::Delete {
                slug: "pickleball".to_owned()
            }
        )
        .await,
        WidgetsResponse::Deleted
    );
    let leftovers: Vec<_> = std::fs::read_dir(&root).unwrap().collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn agents_create_widgets_only_as_themselves() {
    let dir = TempDir::new();
    let service = WidgetsService::open(&dir.0.join("widgets")).unwrap();
    let create = |by: Option<BotId>| WidgetsRequest::Create {
        slug: "a".to_owned(),
        spec: "{}".to_owned(),
        created_by_bot: by,
    };
    use mango_daemon::{Caller, Service};
    let bot = Caller::Bot(BotId(4));
    assert_eq!(service.authorize(bot, &create(Some(BotId(4)))), Ok(()));
    assert!(service.authorize(bot, &create(None)).is_err());
    assert!(service.authorize(bot, &create(Some(BotId(5)))).is_err());
    assert_eq!(service.authorize(Caller::Owner, &create(None)), Ok(()));
    assert!(
        service
            .authorize(Caller::Owner, &create(Some(BotId(4))))
            .is_err()
    );
    assert_eq!(service.authorize(bot, &WidgetsRequest::List), Ok(()));

    let secret = json!({ "source": { "type": "http", "url": "https://x.test", "vault_headers": { "X-Key": "k" }, "interval_secs": 60 } }).to_string();
    let session = Caller::Session(SessionId(3));
    let update = |patch: &str| WidgetsRequest::Update {
        slug: "a".to_owned(),
        patch: patch.to_owned(),
    };
    assert!(service.authorize(session, &update(&secret)).is_err());
    assert!(
        service
            .authorize(
                session,
                &WidgetsRequest::Create {
                    slug: "a".to_owned(),
                    spec: secret.clone(),
                    created_by_bot: None,
                },
            )
            .is_err()
    );
    assert_eq!(
        service.authorize(session, &update(r#"{"title":"B"}"#)),
        Ok(())
    );
    assert_eq!(service.authorize(bot, &update(&secret)), Ok(()));
    assert_eq!(service.authorize(Caller::Owner, &update(&secret)), Ok(()));
}

#[tokio::test]
async fn invalid_specs_are_refused_without_leaving_files() {
    let dir = TempDir::new();
    let root = dir.0.join("widgets");
    let (socket, shutdown, daemon) = serve(WidgetsService::open(&root).unwrap(), &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let text = json!({ "type": "text", "content": "x" });
    let mut deep = text.clone();
    for _ in 0..13 {
        deep = json!({ "type": "vstack", "children": [deep] });
    }
    let wide = json!({ "type": "vstack", "children": vec![text.clone(); 201] });
    for (spec, needle) in [
        (json!({ "layout": text }), "title"),
        (
            json!({ "title": "A", "layout": { "type": "marquee" } }),
            "marquee",
        ),
        (json!({ "title": "A", "layout": deep }), "deep"),
        (json!({ "title": "A", "layout": wide }), "nodes"),
        (
            json!({ "title": "A", "layout": text, "theme": { "accent": "rebeccapurple" } }),
            "color",
        ),
        (
            json!({ "title": "A", "layout": text, "supported_sizes": [] }),
            "supported_sizes",
        ),
        (
            json!({ "title": "A", "layout": text, "supported_sizes": ["small"], "layouts": { "large": text } }),
            "layouts.large",
        ),
        (
            json!({ "title": "A", "layout": { "type": "button", "label": "x", "action": { "type": "open_url", "url": "javascript:alert(1)" } } }),
            "invalid url",
        ),
        (
            json!({ "title": "A", "layout": text, "url": "file:///etc/passwd" }),
            "invalid url",
        ),
        (
            json!({ "title": "A", "layout": text, "source": { "type": "http", "url": "https://x.test", "interval_secs": 5 } }),
            "interval_secs",
        ),
        (
            json!({ "title": "A", "layout": text, "source": { "type": "http", "url": "ftp://x.test", "interval_secs": 60 } }),
            "source url",
        ),
        (
            json!({ "title": "A", "layout": text, "data": [1] }),
            "objects",
        ),
        (
            json!({ "title": "A", "layout": { "type": "grid", "columns": 9, "children": [] } }),
            "columns",
        ),
        (json!({ "title": "A", "layout": text, "bogus": 1 }), "bogus"),
        (
            json!({ "title": "A", "layout": text, "source": { "type": "http", "url": "http://metrics.test/x", "vault_headers": { "Authorization": "token" }, "interval_secs": 60 } }),
            "https://",
        ),
        (
            json!({ "title": "A", "layout": text, "theme": { "background": "background" } }),
            "theme.background",
        ),
    ] {
        let response = ask(
            &mut owner,
            WidgetsRequest::Create {
                slug: "bad".to_owned(),
                spec: spec.to_string(),
                created_by_bot: None,
            },
        )
        .await;
        match response {
            WidgetsResponse::Error(
                WidgetsError::Invalid(message) | WidgetsError::TooLarge(message),
            ) => {
                assert!(message.contains(needle), "{needle}: {message}");
            }
            other => panic!("{needle}: expected a refusal, got {other:?}"),
        }
    }
    let huge = json!({ "title": "A", "layout": text, "data": { "blob": "x".repeat(300 * 1024) } });
    let response = ask(
        &mut owner,
        WidgetsRequest::Create {
            slug: "bad".to_owned(),
            spec: huge.to_string(),
            created_by_bot: None,
        },
    )
    .await;
    assert!(
        matches!(response, WidgetsResponse::Error(WidgetsError::TooLarge(_))),
        "{response:?}"
    );
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn app_backend_sources_refresh_on_create_and_record_failures() {
    let dir = TempDir::new();
    let resolver = FakeResolver::default();
    let service = WidgetsService::open_with(&dir.0.join("widgets"), resolver.clone()).unwrap();
    let (socket, shutdown, daemon) = serve(service, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (_, mut events) = watcher
        .request_stream::<Widgets>(WidgetsRequest::Watch)
        .await
        .unwrap();
    let mut signups = example("weekly-signups");
    signups["source"] = json!({
        "type": "app_backend", "app_slug": "metrics", "method": "signups",
        "params": { "days": 7 }, "interval_secs": 3600, "pick": "result"
    });
    ask(
        &mut owner,
        WidgetsRequest::Create {
            slug: "signups".to_owned(),
            spec: signups.to_string(),
            created_by_bot: None,
        },
    )
    .await;
    assert!(matches!(
        events.next().await,
        Some(Ok(WidgetsEvent::Created(_)))
    ));
    let Some(Ok(WidgetsEvent::DataChanged(refreshed))) = events.next().await else {
        panic!("expected the first refresh");
    };
    assert_eq!(
        spec(&refreshed)["data"],
        json!({ "slug": "metrics", "method": "signups", "params": "{\"days\":7}", "call": 1 })
    );
    assert!(refreshed.refresh.last_refresh_ms.is_some());
    assert_eq!(refreshed.refresh.last_error, None);

    let again = widget(
        ask(
            &mut owner,
            WidgetsRequest::Refresh {
                slug: "signups".to_owned(),
            },
        )
        .await,
    );
    assert_eq!(spec(&again)["data"]["call"], 2);

    let patch = json!({ "source": { "type": "app_backend", "app_slug": "broken", "method": "x", "interval_secs": 3600 } });
    ask(
        &mut owner,
        WidgetsRequest::Update {
            slug: "signups".to_owned(),
            patch: patch.to_string(),
        },
    )
    .await;
    let failed = ask(
        &mut owner,
        WidgetsRequest::Refresh {
            slug: "signups".to_owned(),
        },
    )
    .await;
    assert_eq!(
        failed,
        WidgetsResponse::Error(WidgetsError::Refresh("backend crashed".to_owned()))
    );
    let current = widget(
        ask(
            &mut owner,
            WidgetsRequest::Get {
                slug: "signups".to_owned(),
            },
        )
        .await,
    );
    assert_eq!(
        current.refresh.last_error.as_deref(),
        Some("backend crashed")
    );
    assert_eq!(spec(&current)["data"]["call"], 2);
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn unreadable_widget_files_are_moved_aside_and_the_slug_freed() {
    let dir = TempDir::new();
    let root = dir.0.join("widgets");
    std::fs::create_dir_all(root.join("pickleball")).unwrap();
    std::fs::write(root.join("pickleball/widget.json"), "{ not json").unwrap();
    let service = WidgetsService::open(&root).unwrap();
    let (socket, shutdown, daemon) = serve(service, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    assert_eq!(
        ask(&mut owner, WidgetsRequest::List).await,
        WidgetsResponse::Widgets(Vec::new())
    );
    let created = widget(
        ask(
            &mut owner,
            WidgetsRequest::Create {
                slug: "pickleball".to_owned(),
                spec: example("pickleball").to_string(),
                created_by_bot: None,
            },
        )
        .await,
    );
    assert_eq!(created.revision, 1);
    let aside: Vec<String> = std::fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("pickleball.unreadable-"))
        .collect();
    assert_eq!(aside.len(), 1);
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn unchanged_refreshes_stay_quiet_and_source_changes_refresh_at_once() {
    let dir = TempDir::new();
    let service =
        WidgetsService::open_with(&dir.0.join("widgets"), FakeResolver::default()).unwrap();
    let (socket, shutdown, daemon) = serve(service, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (_, mut events) = watcher
        .request_stream::<Widgets>(WidgetsRequest::Watch)
        .await
        .unwrap();
    let mut signups = example("weekly-signups");
    signups["source"] = json!({
        "type": "app_backend", "app_slug": "steady", "method": "total",
        "interval_secs": 3600, "pick": "result"
    });
    ask(
        &mut owner,
        WidgetsRequest::Create {
            slug: "signups".to_owned(),
            spec: signups.to_string(),
            created_by_bot: None,
        },
    )
    .await;
    assert!(matches!(
        events.next().await,
        Some(Ok(WidgetsEvent::Created(_)))
    ));
    let Some(Ok(WidgetsEvent::DataChanged(first))) = events.next().await else {
        panic!("expected the first refresh");
    };
    assert_eq!(spec(&first)["data"], json!({ "total": 7 }));

    let again = widget(
        ask(
            &mut owner,
            WidgetsRequest::Refresh {
                slug: "signups".to_owned(),
            },
        )
        .await,
    );
    assert_eq!(again.revision, first.revision);
    assert!(again.refresh.last_refresh_ms >= first.refresh.last_refresh_ms);

    let patch = json!({ "source": { "type": "app_backend", "app_slug": "metrics", "method": "signups", "interval_secs": 3600, "pick": "result" } });
    ask(
        &mut owner,
        WidgetsRequest::Update {
            slug: "signups".to_owned(),
            patch: patch.to_string(),
        },
    )
    .await;
    let Some(Ok(WidgetsEvent::Updated(updated))) = events.next().await else {
        panic!("expected the update right after the first refresh");
    };
    assert_eq!(updated.revision, first.revision + 1);
    let Some(Ok(WidgetsEvent::DataChanged(rescheduled))) = events.next().await else {
        panic!("expected a refresh from the new source");
    };
    assert_eq!(spec(&rescheduled)["data"]["slug"], "metrics");
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn http_sources_follow_only_same_origin_redirects() {
    let origin = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let elsewhere = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let address = origin.local_addr().unwrap();
    let foreign = elsewhere.local_addr().unwrap();
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    let server = tokio::spawn(async move {
        loop {
            let (mut stream, _) = origin.accept().await.unwrap();
            let mut buffer = vec![0_u8; 4096];
            let read = stream.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..read]).to_lowercase();
            let path = request
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_owned();
            log.lock().unwrap().push((
                path.clone(),
                request.contains("x-key: bearer secret-of-key"),
            ));
            let response = match path.as_str() {
                "/same" => "HTTP/1.1 302 Found\r\nlocation: /final\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_owned(),
                "/final" => {
                    let body = json!({ "ok": true }).to_string();
                    format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
                }
                _ => format!("HTTP/1.1 302 Found\r\nlocation: http://{foreign}/steal\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"),
            };
            stream.write_all(response.as_bytes()).await.unwrap();
        }
    });
    let dir = TempDir::new();
    let service =
        WidgetsService::open_with(&dir.0.join("widgets"), FakeResolver::default()).unwrap();
    let (socket, shutdown, daemon) = serve(service, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut watcher = Client::connect_unix(&socket).await.unwrap();
    let (_, mut events) = watcher
        .request_stream::<Widgets>(WidgetsRequest::Watch)
        .await
        .unwrap();
    for slug in ["same", "cross"] {
        let mut spec = example("weekly-signups");
        spec["source"] = json!({
            "type": "http", "url": format!("http://{address}/{slug}"),
            "vault_headers": { "X-Key": "key" }, "interval_secs": 3600
        });
        ask(
            &mut owner,
            WidgetsRequest::Create {
                slug: slug.to_owned(),
                spec: spec.to_string(),
                created_by_bot: None,
            },
        )
        .await;
        assert!(matches!(
            events.next().await,
            Some(Ok(WidgetsEvent::Created(_)))
        ));
        let Some(Ok(WidgetsEvent::DataChanged(refreshed))) = events.next().await else {
            panic!("expected the first refresh of {slug}");
        };
        if slug == "same" {
            assert_eq!(
                spec_of(WidgetsResponse::Widget(refreshed))["data"],
                json!({ "ok": true })
            );
        } else {
            let error = refreshed.refresh.last_error.unwrap_or_default();
            assert!(error.contains("302"), "{error}");
        }
    }
    server.abort();
    let mut seen = seen.lock().unwrap().clone();
    seen.sort();
    assert_eq!(
        seen,
        [
            ("/cross".to_owned(), true),
            ("/final".to_owned(), true),
            ("/same".to_owned(), true),
        ]
    );
    assert!(
        tokio::time::timeout(Duration::ZERO, elsewhere.accept())
            .await
            .is_err()
    );
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

fn spec_of(response: WidgetsResponse) -> Value {
    spec(&widget(response))
}

#[tokio::test]
async fn http_sources_send_vault_headers_and_pick_the_answer() {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let mut seen = Vec::new();
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0_u8; 4096];
            let read = stream.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..read]).to_lowercase();
            seen.push(request.contains("authorization: bearer secret-of-metrics-token"));
            let body = json!({ "week": { "total": 1300, "counts": [1, 2, 3] } }).to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        }
        seen
    });
    let dir = TempDir::new();
    let service =
        WidgetsService::open_with(&dir.0.join("widgets"), FakeResolver::default()).unwrap();
    let (socket, shutdown, daemon) = serve(service, &dir).await;
    let mut owner = Client::connect_unix(&socket).await.unwrap();
    let mut signups = example("weekly-signups");
    signups["source"] = json!({
        "type": "http", "url": format!("http://{address}/signups"),
        "vault_headers": { "Authorization": "metrics-token" },
        "interval_secs": 3600, "pick": "week"
    });
    ask(
        &mut owner,
        WidgetsRequest::Create {
            slug: "signups".to_owned(),
            spec: signups.to_string(),
            created_by_bot: None,
        },
    )
    .await;
    let refreshed = widget(
        ask(
            &mut owner,
            WidgetsRequest::Refresh {
                slug: "signups".to_owned(),
            },
        )
        .await,
    );
    assert_eq!(
        spec(&refreshed)["data"],
        json!({ "total": 1300, "counts": [1, 2, 3] })
    );
    assert_eq!(server.await.unwrap(), [true, true]);
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}

#[tokio::test]
async fn an_old_daemon_reports_the_widgets_family_as_unknown() {
    let dir = TempDir::new();
    let socket = dir.0.join("mango.sock");
    let services = Services::new().identify_with(OwnerCallers);
    let (shutdown, stopped) = oneshot::channel::<()>();
    let daemon = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        FakeIdentity,
        services,
        async {
            stopped.await.ok();
        },
    ));
    for _ in 0..500 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut client = Client::connect_unix(&socket).await.unwrap();
    let error = client
        .request::<Widgets>(WidgetsRequest::List)
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            ClientError::Failure(RequestError::UnsupportedFamily(_))
        ),
        "{error:?}"
    );
    let _ = shutdown.send(());
    daemon.await.unwrap().unwrap();
}
