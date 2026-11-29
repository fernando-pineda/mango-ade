use std::fs::{self, DirBuilder};
use std::net::Ipv4Addr;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

use mango_client::{Client, ClientError};
use mango_daemon::{DaemonError, Services};
use mango_protocol::core::{Core, CoreRequest, CoreResponse};
use mango_transport::UnixError;

use crate::support::{Daemon, FakeIdentity, TempDir, free_udp_port, spawn, wait_until};

const LOCALHOST: Ipv4Addr = Ipv4Addr::LOCALHOST;
const PERMISSION_BITS: u32 = 0o777;

fn identity() -> FakeIdentity {
    FakeIdentity::owner_at(LOCALHOST)
}

async fn pings(socket: &std::path::Path) {
    let mut client = Client::connect_unix(socket).await.unwrap();
    assert_eq!(
        client.request::<Core>(CoreRequest::Ping).await.unwrap(),
        CoreResponse::Pong
    );
}

fn mode(path: &std::path::Path) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & PERMISSION_BITS
}

#[tokio::test]
async fn stale_socket_file_is_replaced() {
    let dir = TempDir::new();
    let socket = dir.path().join("mango.sock");
    drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
    assert!(socket.exists());
    let (shutdown, task) = spawn(
        socket.clone(),
        free_udp_port(LOCALHOST),
        identity(),
        Services::new(),
    );
    wait_until(|| std::os::unix::net::UnixStream::connect(&socket).is_ok()).await;
    pings(&socket).await;
    shutdown.send(()).unwrap();
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn second_daemon_on_a_live_socket_stops_and_the_first_keeps_serving() {
    let daemon = Daemon::start(identity(), Services::new()).await;
    let (_shutdown, second) = spawn(
        daemon.socket.clone(),
        free_udp_port(LOCALHOST),
        identity(),
        Services::new(),
    );
    let error = second.await.unwrap().unwrap_err();
    assert!(
        matches!(error, DaemonError::Unix(UnixError::AlreadyRunning(path)) if path == daemon.socket)
    );
    pings(&daemon.socket).await;
    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn socket_is_private_to_the_user_in_a_private_new_directory() {
    let dir = TempDir::new();
    let created = dir.path().join("runtime");
    let socket = created.join("mango.sock");
    let (shutdown, task) = spawn(
        socket.clone(),
        free_udp_port(LOCALHOST),
        identity(),
        Services::new(),
    );
    wait_until(|| socket.exists()).await;
    assert_eq!(mode(&created), 0o700);
    assert_eq!(mode(&socket), 0o600);
    shutdown.send(()).unwrap();
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn directory_open_to_other_users_is_refused() {
    let dir = TempDir::new();
    let open = dir.path().join("open");
    DirBuilder::new().mode(0o755).create(&open).unwrap();
    fs::set_permissions(&open, fs::Permissions::from_mode(0o755)).unwrap();
    let socket = open.join("mango.sock");
    let (_shutdown, task) = spawn(
        socket,
        free_udp_port(LOCALHOST),
        identity(),
        Services::new(),
    );
    let error = task.await.unwrap().unwrap_err();
    assert!(matches!(error, DaemonError::Unix(UnixError::DirTooOpen(path)) if path == open));
}

#[tokio::test]
async fn client_on_a_missing_socket_names_the_path() {
    let dir = TempDir::new();
    let socket = dir.path().join("absent.sock");
    let Err(error) = Client::connect_unix(&socket).await else {
        panic!("expected the daemon to be unreachable");
    };
    assert!(matches!(&error, ClientError::Unreachable { path, .. } if *path == socket));
    assert!(error.to_string().contains(&socket.display().to_string()));
}

#[tokio::test]
async fn shutdown_stops_the_daemon_and_removes_the_socket() {
    let daemon = Daemon::start(identity(), Services::new()).await;
    let socket = daemon.socket.clone();
    daemon.stop().await.unwrap();
    assert!(!socket.exists());
}

#[tokio::test]
async fn regular_file_at_the_socket_path_is_kept_and_refused() {
    let dir = TempDir::new();
    let socket = dir.path().join("mango.sock");
    fs::write(&socket, b"keep").unwrap();
    let (_shutdown, task) = spawn(
        socket.clone(),
        free_udp_port(LOCALHOST),
        identity(),
        Services::new(),
    );
    let error = task.await.unwrap().unwrap_err();
    assert!(matches!(error, DaemonError::Unix(UnixError::NotASocket(path)) if path == socket));
    assert_eq!(fs::read(&socket).unwrap(), b"keep");
}
