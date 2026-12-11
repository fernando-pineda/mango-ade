use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, DaemonError, Evidence, Services, serve_until};
use mango_design::document::Node;
use mango_design::{
    Design, DesignError, DesignEvent, DesignRequest, DesignResponse, DesignService, NewPage,
    PageId, PageSummary, Project, ProjectId, ProjectSpec,
};
use mango_protocol::session::{SessionId, SessionKey};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use serde_json::json;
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
    async fn start() -> Self {
        let dir = TempDir::new();
        Self::start_in(dir).await
    }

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

    async fn ask(&mut self, request: DesignRequest) -> DesignResponse {
        self.client.request::<Design>(request).await.unwrap()
    }

    async fn other(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    async fn stop(self) -> TempDir {
        drop(self.client);
        self.shutdown.send(()).unwrap();
        self.task.await.unwrap().unwrap();
        self.dir
    }

    async fn project(&mut self, name: &str) -> Project {
        match self
            .ask(DesignRequest::CreateProject(ProjectSpec {
                name: name.to_owned(),
                description: String::new(),
            }))
            .await
        {
            DesignResponse::Project(project) => project,
            other => panic!("{other:?}"),
        }
    }

    async fn pages(&mut self, project: ProjectId) -> Vec<PageSummary> {
        match self.ask(DesignRequest::GetProject(project)).await {
            DesignResponse::Detail(detail) => detail.pages,
            other => panic!("{other:?}"),
        }
    }

    async fn nodes(&mut self, project: ProjectId, page: PageId) -> Vec<Node> {
        match self
            .ask(DesignRequest::GetPages {
                project,
                pages: vec![page],
            })
            .await
        {
            DesignResponse::Pages(mut pages) => {
                serde_json::from_str(&pages.remove(0).nodes).unwrap()
            }
            other => panic!("{other:?}"),
        }
    }

    async fn mutate(
        &mut self,
        project: ProjectId,
        page: PageId,
        ops: serde_json::Value,
    ) -> DesignResponse {
        self.ask(DesignRequest::MutateNodes {
            project,
            page,
            origin: "client-a".to_owned(),
            expected_revision: None,
            ops: ops.to_string(),
        })
        .await
    }
}

fn rect(id: &str, parent: &str, x: f64) -> serde_json::Value {
    json!({ "id": id, "parent": parent, "name": id, "kind": "rect", "x": x, "y": 40, "width": 120, "height": 80, "style": { "fill": "#ff8800", "radius": 8 } })
}

#[tokio::test]
async fn a_new_project_has_a_desktop_frame_and_edits_reach_watchers() {
    let mut daemon = Daemon::start().await;
    let mut watcher = daemon.other().await;
    let project = daemon.project("Landing").await;
    assert_eq!(project.page_count, 1);
    let (response, mut events) = watcher
        .request_stream::<Design>(DesignRequest::Watch(Some(project.id)))
        .await
        .unwrap();
    assert_eq!(response, DesignResponse::Done);
    let page = daemon.pages(project.id).await[0].clone();
    assert_eq!(page.name, "Page 1");
    let nodes = daemon.nodes(project.id, page.id).await;
    assert_eq!(nodes.len(), 1);
    assert_eq!((nodes[0].width, nodes[0].height), (1440.0, 900.0));
    let response = daemon
        .mutate(
            project.id,
            page.id,
            json!([{ "op": "insert", "node": rect("card", "desktop", 24.0) }]),
        )
        .await;
    let DesignResponse::Summary(summary) = response else {
        panic!("{response:?}");
    };
    assert_eq!(summary.revision, 2);
    assert_eq!(summary.node_count, 2);
    let event = loop {
        if let DesignEvent::NodesChanged {
            origin, ops, page, ..
        } = events.next().await.unwrap().unwrap()
        {
            break (origin, ops, page);
        }
    };
    assert_eq!(event.0, "client-a");
    let sent: serde_json::Value = serde_json::from_str(&event.1.unwrap()).unwrap();
    let inserted = &sent[0]["node"];
    assert_eq!(inserted["id"], "card");
    assert_eq!(inserted["visible"], true);
    assert_eq!(inserted["style"]["opacity"], 1.0);
    assert!(inserted["style"]["stroke"].is_null() && inserted["layout"].is_null());
    assert_eq!(event.2.revision, 2);
    let conflict = daemon
        .ask(DesignRequest::MutateNodes {
            project: project.id,
            page: page.id,
            origin: "agent".to_owned(),
            expected_revision: Some(1),
            ops: "[]".to_owned(),
        })
        .await;
    assert_eq!(conflict, DesignResponse::Error(DesignError::Conflict(2)));
    drop(watcher);
    daemon.stop().await;
}

#[tokio::test]
async fn invalid_batches_change_nothing() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Atomic").await;
    let page = daemon.pages(project.id).await[0].id;
    let response = daemon
        .mutate(
            project.id,
            page,
            json!([{ "op": "insert", "node": rect("ok", "desktop", 0.0) }, { "op": "delete", "id": "missing" }]),
        )
        .await;
    assert_eq!(
        response,
        DesignResponse::Error(DesignError::UnknownNode("missing".to_owned()))
    );
    assert_eq!(daemon.nodes(project.id, page).await.len(), 1);
    assert_eq!(daemon.pages(project.id).await[0].revision, 1);
    daemon.stop().await;
}

#[tokio::test]
async fn pages_are_placed_side_by_side_reordered_renamed_and_deleted() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Flows").await;
    let frame = json!([{ "id": "f", "name": "Mobile", "kind": "frame", "x": 0, "y": 0, "width": 390, "height": 844, "frame": { "breakpoint": "mobile" } }]).to_string();
    let response = daemon
        .ask(DesignRequest::CreatePages {
            project: project.id,
            pages: vec![
                NewPage {
                    name: "Signup".to_owned(),
                    index: Some(0),
                    nodes: frame.clone(),
                    placed: false,
                },
                NewPage {
                    name: "Checkout".to_owned(),
                    index: None,
                    nodes: frame,
                    placed: false,
                },
            ],
        })
        .await;
    let DesignResponse::Summaries(created) = response else {
        panic!("{response:?}");
    };
    let pages = daemon.pages(project.id).await;
    let names: Vec<&str> = pages.iter().map(|page| page.name.as_str()).collect();
    assert_eq!(names, ["Signup", "Page 1", "Checkout"]);
    let first = created[0].bounds.unwrap();
    let second = created[1].bounds.unwrap();
    assert_eq!(first.x, 1440.0 + 160.0);
    assert_eq!(second.x, first.x + 390.0 + 160.0);
    daemon
        .ask(DesignRequest::MovePage {
            project: project.id,
            page: created[1].id,
            index: 0,
        })
        .await;
    daemon
        .ask(DesignRequest::RenamePage {
            project: project.id,
            page: created[0].id,
            name: "  Sign up ".to_owned(),
        })
        .await;
    daemon
        .ask(DesignRequest::DeletePage {
            project: project.id,
            page: pages[1].id,
        })
        .await;
    let pages = daemon.pages(project.id).await;
    let listed: Vec<(&str, u32)> = pages
        .iter()
        .map(|page| (page.name.as_str(), page.position))
        .collect();
    assert_eq!(listed, [("Checkout", 0), ("Sign up", 1)]);
    let DesignResponse::Versions(versions) =
        daemon.ask(DesignRequest::ListVersions(project.id)).await
    else {
        panic!();
    };
    assert_eq!(versions[0].name, "Before deleting Page 1");
    daemon.stop().await;
}

#[tokio::test]
async fn restoring_a_version_brings_pages_back_with_newer_revisions_and_a_safety_copy() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("History").await;
    let page = daemon.pages(project.id).await[0].id;
    daemon
        .mutate(
            project.id,
            page,
            json!([{ "op": "insert", "node": rect("keep", "desktop", 0.0) }]),
        )
        .await;
    let DesignResponse::Version(named) = daemon
        .ask(DesignRequest::CreateVersion {
            project: project.id,
            name: "v1".to_owned(),
        })
        .await
    else {
        panic!();
    };
    daemon
        .mutate(project.id, page, json!([{ "op": "delete", "id": "keep" }, { "op": "update", "id": "desktop", "set": { "name": "Changed" } }]))
        .await;
    let before = daemon.pages(project.id).await[0].revision;
    let DesignResponse::Version(safety) = daemon
        .ask(DesignRequest::RestoreVersion {
            project: project.id,
            version: named.id,
        })
        .await
    else {
        panic!();
    };
    assert!(safety.auto);
    let pages = daemon.pages(project.id).await;
    assert!(pages[0].revision > before);
    let nodes = daemon.nodes(project.id, page).await;
    assert_eq!(nodes.len(), 2);
    assert_eq!(nodes[0].name, "Desktop");
    let DesignResponse::Versions(versions) =
        daemon.ask(DesignRequest::ListVersions(project.id)).await
    else {
        panic!();
    };
    assert!(versions.iter().any(|version| version.id == safety.id));
    daemon.stop().await;
}

#[tokio::test]
async fn only_the_owner_deletes_projects() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Owned").await;
    let mut session = Client::connect_unix_as(&daemon.socket, Some(SessionKey("s".to_owned())))
        .await
        .unwrap();
    let refused = session
        .request::<Design>(DesignRequest::DeleteProject(project.id))
        .await;
    assert!(refused.is_err());
    let renamed = session
        .request::<Design>(DesignRequest::UpdateProject {
            project: project.id,
            patch: mango_design::ProjectPatch {
                name: Some("Agent renamed".to_owned()),
                ..Default::default()
            },
        })
        .await
        .unwrap();
    assert!(matches!(renamed, DesignResponse::Project(project) if project.name == "Agent renamed"));
    assert_eq!(
        daemon.ask(DesignRequest::DeleteProject(project.id)).await,
        DesignResponse::Done
    );
    let DesignResponse::Projects(projects) = daemon.ask(DesignRequest::ListProjects).await else {
        panic!();
    };
    assert!(projects.is_empty());
    daemon.stop().await;
}

#[tokio::test]
async fn assets_are_sniffed_served_and_kept_while_used() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Assets").await;
    let page = daemon.pages(project.id).await[0].id;
    let refused = daemon
        .ask(DesignRequest::AddAsset {
            project: project.id,
            name: "x.png".to_owned(),
            bytes: b"#!/bin/sh".to_vec(),
        })
        .await;
    assert!(matches!(
        refused,
        DesignResponse::Error(DesignError::Invalid(_))
    ));
    let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
    let DesignResponse::Asset(asset) = daemon
        .ask(DesignRequest::AddAsset {
            project: project.id,
            name: "logo.svg".to_owned(),
            bytes: png.clone(),
        })
        .await
    else {
        panic!();
    };
    assert_eq!(asset.mime, "image/png");
    let DesignResponse::AssetData(data) = daemon
        .ask(DesignRequest::GetAsset {
            project: project.id,
            asset: asset.id,
        })
        .await
    else {
        panic!();
    };
    assert_eq!(data.bytes, png);
    daemon
        .mutate(project.id, page, json!([{ "op": "insert", "node": { "id": "img", "parent": "desktop", "name": "Logo", "kind": "image", "x": 0, "y": 0, "width": 64, "height": 64, "asset": asset.id } }]))
        .await;
    let busy = daemon
        .ask(DesignRequest::DeleteAsset {
            project: project.id,
            asset: asset.id,
        })
        .await;
    assert!(matches!(
        busy,
        DesignResponse::Error(DesignError::Invalid(_))
    ));
    daemon
        .mutate(project.id, page, json!([{ "op": "delete", "id": "img" }]))
        .await;
    let DesignResponse::LibraryItem(item) = daemon
        .ask(DesignRequest::SaveLibraryItem {
            project: project.id,
            name: "Logo".to_owned(),
            category: "Brand".to_owned(),
            nodes: json!([{ "id": "img", "parent": null, "name": "Logo", "kind": "image", "x": 0, "y": 0, "width": 64, "height": 64, "asset": asset.id }]).to_string(),
        })
        .await
    else {
        panic!();
    };
    assert!(matches!(
        daemon
            .ask(DesignRequest::DeleteAsset {
                project: project.id,
                asset: asset.id,
            })
            .await,
        DesignResponse::Error(DesignError::Invalid(_))
    ));
    daemon
        .ask(DesignRequest::DeleteLibraryItem {
            project: project.id,
            item: item.id,
        })
        .await;
    assert_eq!(
        daemon
            .ask(DesignRequest::DeleteAsset {
                project: project.id,
                asset: asset.id
            })
            .await,
        DesignResponse::Done
    );
    daemon.stop().await;
}

#[tokio::test]
async fn data_survives_a_restart_and_a_corrupt_database_degrades_to_errors() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Durable").await;
    let dir = daemon.stop().await;
    let mut daemon = Daemon::start_in(dir).await;
    let DesignResponse::Projects(projects) = daemon.ask(DesignRequest::ListProjects).await else {
        panic!();
    };
    assert_eq!(projects[0].id, project.id);
    let dir = daemon.stop().await;
    std::fs::write(
        dir.path().join("design/design.sqlite3"),
        b"not a database at all, sorry",
    )
    .unwrap();
    let mut daemon = Daemon::start_in(dir).await;
    assert!(matches!(
        daemon.ask(DesignRequest::ListProjects).await,
        DesignResponse::Error(DesignError::Storage(_))
    ));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_320_page_project_stays_fast_to_load_edit_and_snapshot() {
    let mut daemon = Daemon::start().await;
    let project = daemon.project("Stress").await;
    let pages: Vec<NewPage> = (0..320)
        .map(|index| {
            let mut nodes = vec![json!({ "id": "frame", "name": format!("Screen {index}"), "kind": "frame", "x": 0, "y": 0, "width": 1440, "height": 900, "frame": { "breakpoint": "desktop" }, "style": { "fill": "#ffffff" } })];
            nodes.extend((0..14).map(|child| rect(&format!("n{child}"), "frame", f64::from(child) * 90.0)));
            NewPage { name: format!("Screen {index}"), index: None, nodes: serde_json::Value::Array(nodes).to_string(), placed: false }
        })
        .collect();
    for chunk in pages.chunks(64) {
        let response = daemon
            .ask(DesignRequest::CreatePages {
                project: project.id,
                pages: chunk.to_vec(),
            })
            .await;
        assert!(
            matches!(response, DesignResponse::Summaries(_)),
            "{response:?}"
        );
    }
    let started = Instant::now();
    let summaries = daemon.pages(project.id).await;
    let manifest = started.elapsed();
    assert_eq!(summaries.len(), 321);
    let ids: Vec<PageId> = summaries.iter().take(64).map(|page| page.id).collect();
    let started = Instant::now();
    let DesignResponse::Pages(loaded) = daemon
        .ask(DesignRequest::GetPages {
            project: project.id,
            pages: ids,
        })
        .await
    else {
        panic!();
    };
    let batch = started.elapsed();
    assert_eq!(loaded.len(), 64);
    let target = summaries[200].id;
    daemon.mutate(project.id, target, json!([])).await;
    let started = Instant::now();
    let response = daemon
        .mutate(
            project.id,
            target,
            json!([{ "op": "update", "id": "n3", "set": { "x": 999 } }]),
        )
        .await;
    let edit = started.elapsed();
    assert!(
        matches!(response, DesignResponse::Summary(_)),
        "{response:?}"
    );
    let started = Instant::now();
    let DesignResponse::Version(version) = daemon
        .ask(DesignRequest::CreateVersion {
            project: project.id,
            name: "stress".to_owned(),
        })
        .await
    else {
        panic!();
    };
    let snapshot = started.elapsed();
    assert_eq!(version.page_count, 321);
    let started = Instant::now();
    assert!(matches!(
        daemon
            .ask(DesignRequest::RestoreVersion {
                project: project.id,
                version: version.id
            })
            .await,
        DesignResponse::Version(_)
    ));
    let restore = started.elapsed();
    eprintln!(
        "320-page store: manifest {manifest:?}, 64-page batch {batch:?}, one edit {edit:?}, snapshot {snapshot:?}, restore {restore:?}"
    );
    assert!(manifest < Duration::from_secs(1));
    assert!(edit < Duration::from_secs(1));
    daemon.stop().await;
}
