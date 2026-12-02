use mango_client::{Client, ClientError};
use mango_protocol::{Family, FamilyId, NoEvent, RequestError};
use serde::{Deserialize, Serialize};

use crate::place::{CommandError, Connector};

pub const PUSH_FAMILY_ID: FamilyId = FamilyId(8);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushEnvironment {
    Sandbox,
    Production,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushRequest {
    RegisterDevice {
        token: String,
        environment: PushEnvironment,
        device_name: Option<String>,
    },
    UnregisterDevice {
        token: String,
    },
    Status,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushResponse {
    Registered,
    Unregistered,
    Status { configured: bool, device_count: u64 },
}

pub struct Push;

impl Family for Push {
    const ID: FamilyId = PUSH_FAMILY_ID;
    const VERSION: u16 = 1;
    type Request = PushRequest;
    type Response = PushResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushStatusDto {
    pub supported: bool,
    pub configured: bool,
    pub device_count: u64,
}

pub async fn register_device(
    connector: &Connector,
    token: String,
    environment: PushEnvironment,
    device_name: Option<String>,
) -> Result<bool, CommandError> {
    let mut client = connector.connect().await?;
    register_device_client(&mut client, token, environment, device_name).await
}

pub async fn unregister_device(connector: &Connector, token: String) -> Result<bool, CommandError> {
    let mut client = connector.connect().await?;
    unregister_device_client(&mut client, token).await
}

pub async fn status(connector: &Connector) -> Result<PushStatusDto, CommandError> {
    let mut client = connector.connect().await?;
    status_client(&mut client).await
}

async fn register_device_client(
    client: &mut Client,
    token: String,
    environment: PushEnvironment,
    device_name: Option<String>,
) -> Result<bool, CommandError> {
    let request = PushRequest::RegisterDevice {
        token,
        environment,
        device_name,
    };
    match send(client, request).await? {
        Some(PushResponse::Registered) => Ok(true),
        None => Ok(false),
        Some(_) => Err(CommandError::Unexpected),
    }
}

async fn unregister_device_client(
    client: &mut Client,
    token: String,
) -> Result<bool, CommandError> {
    match send(client, PushRequest::UnregisterDevice { token }).await? {
        Some(PushResponse::Unregistered) => Ok(true),
        None => Ok(false),
        Some(_) => Err(CommandError::Unexpected),
    }
}

async fn status_client(client: &mut Client) -> Result<PushStatusDto, CommandError> {
    match send(client, PushRequest::Status).await? {
        Some(PushResponse::Status {
            configured,
            device_count,
        }) => Ok(PushStatusDto {
            supported: true,
            configured,
            device_count,
        }),
        None => Ok(PushStatusDto {
            supported: false,
            configured: false,
            device_count: 0,
        }),
        Some(_) => Err(CommandError::Unexpected),
    }
}

async fn send(
    client: &mut Client,
    request: PushRequest,
) -> Result<Option<PushResponse>, CommandError> {
    match client.request::<Push>(request).await {
        Ok(response) => Ok(Some(response)),
        Err(ClientError::Failure(RequestError::UnsupportedFamily(id))) if id == Push::ID => {
            Ok(None)
        }
        Err(error) => Err(CommandError::Client(error)),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};

    use mango_client::Client;
    use mango_daemon::{DaemonConfig, EventSink, Service, Services, serve_until};
    use mango_protocol::{Family, FamilyId, RequestHeader, RequestId, decode_header, encode};
    use tokio::sync::oneshot;

    use super::*;
    use crate::test_daemon::NoNetwork;

    type RegisteredDevices = Arc<Mutex<HashMap<String, (PushEnvironment, Option<String>)>>>;

    struct FakePushService {
        configured: bool,
        devices: RegisteredDevices,
    }

    impl Service for FakePushService {
        type Family = Push;

        async fn handle(&self, request: PushRequest, _events: EventSink<Push>) -> PushResponse {
            let mut devices = self.devices.lock().unwrap();
            match request {
                PushRequest::RegisterDevice {
                    token,
                    environment,
                    device_name,
                } => {
                    devices.insert(token, (environment, device_name));
                    PushResponse::Registered
                }
                PushRequest::UnregisterDevice { token } => {
                    devices.remove(&token);
                    PushResponse::Unregistered
                }
                PushRequest::Status => PushResponse::Status {
                    configured: self.configured,
                    device_count: devices.len() as u64,
                },
            }
        }
    }

    fn temp_socket() -> (PathBuf, PathBuf) {
        use std::fs::DirBuilder;
        use std::os::unix::fs::DirBuilderExt;

        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-push-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let socket = dir.join("mango.sock");
        (dir, socket)
    }

    async fn spawn_daemon(
        socket: PathBuf,
        services: Services,
    ) -> (oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let handle = tokio::spawn(async move {
            let _ = serve_until(config, NoNetwork, services, async {
                let _ = shutdown_rx.await;
            })
            .await;
        });
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        (shutdown_tx, handle)
    }

    #[test]
    fn wire_contract_matches_family_8_and_postcard_order() {
        assert_eq!(Push::ID, FamilyId(8));
        assert_eq!(Push::VERSION, 1);

        assert_eq!(
            postcard::to_allocvec(&PushEnvironment::Sandbox).unwrap(),
            vec![0]
        );
        assert_eq!(
            postcard::to_allocvec(&PushEnvironment::Production).unwrap(),
            vec![1]
        );
        assert_eq!(
            serde_json::to_string(&PushEnvironment::Sandbox).unwrap(),
            "\"sandbox\""
        );
        assert_eq!(
            serde_json::to_string(&PushEnvironment::Production).unwrap(),
            "\"production\""
        );

        let register = PushRequest::RegisterDevice {
            token: "deadbeef".to_owned(),
            environment: PushEnvironment::Production,
            device_name: Some("Fernando iPhone".to_owned()),
        };
        let header = RequestHeader {
            id: RequestId(42),
            family: Push::ID,
            family_version: Push::VERSION,
        };
        let frame = encode(&header, &register).unwrap();
        let (decoded_header, body) = decode_header::<RequestHeader>(&frame).unwrap();
        assert_eq!(decoded_header.family, FamilyId(8));
        assert_eq!(decoded_header.family_version, 1);
        assert_eq!(decoded_header.id, RequestId(42));
        assert_eq!(body[0], 0);
        let decoded_req: PushRequest = postcard::from_bytes(body).unwrap();
        assert_eq!(decoded_req, register);

        let unregister = PushRequest::UnregisterDevice {
            token: "deadbeef".to_owned(),
        };
        let unregister_bytes = postcard::to_allocvec(&unregister).unwrap();
        assert_eq!(unregister_bytes[0], 1);
        assert_eq!(
            postcard::from_bytes::<PushRequest>(&unregister_bytes).unwrap(),
            unregister
        );

        let status_bytes = postcard::to_allocvec(&PushRequest::Status).unwrap();
        assert_eq!(status_bytes, vec![2]);
        assert_eq!(
            postcard::from_bytes::<PushRequest>(&status_bytes).unwrap(),
            PushRequest::Status
        );

        assert_eq!(
            postcard::to_allocvec(&PushResponse::Registered).unwrap(),
            vec![0]
        );
        assert_eq!(
            postcard::to_allocvec(&PushResponse::Unregistered).unwrap(),
            vec![1]
        );
        let status_resp = PushResponse::Status {
            configured: true,
            device_count: 3,
        };
        let status_resp_bytes = postcard::to_allocvec(&status_resp).unwrap();
        assert_eq!(status_resp_bytes, vec![2, 1, 3]);
        assert_eq!(
            postcard::from_bytes::<PushResponse>(&status_resp_bytes).unwrap(),
            status_resp
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn round_trips_register_status_and_unregister_over_family_8() {
        let (dir, socket) = temp_socket();
        let devices = Arc::new(Mutex::new(HashMap::new()));
        let services = Services::new()
            .with(FakePushService {
                configured: true,
                devices: devices.clone(),
            })
            .unwrap();
        let (shutdown, handle) = spawn_daemon(socket.clone(), services).await;

        let mut client = Client::connect_unix(&socket).await.unwrap();
        let registered = register_device_client(
            &mut client,
            "aabbcc".to_owned(),
            PushEnvironment::Production,
            Some("iPhone 16".to_owned()),
        )
        .await
        .unwrap();
        assert!(registered);

        let st = status_client(&mut client).await.unwrap();
        assert_eq!(
            st,
            PushStatusDto {
                supported: true,
                configured: true,
                device_count: 1,
            }
        );

        let unregistered = unregister_device_client(&mut client, "aabbcc".to_owned())
            .await
            .unwrap();
        assert!(unregistered);

        let st_after = status_client(&mut client).await.unwrap();
        assert_eq!(st_after.device_count, 0);

        let _ = shutdown.send(());
        let _ = handle.await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn degrades_gracefully_on_unsupported_family() {
        let (dir, socket) = temp_socket();
        let (shutdown, handle) = spawn_daemon(socket.clone(), Services::new()).await;

        let mut client = Client::connect_unix(&socket).await.unwrap();
        assert!(
            !register_device_client(
                &mut client,
                "aabbcc".to_owned(),
                PushEnvironment::Sandbox,
                None,
            )
            .await
            .unwrap()
        );
        assert!(
            !unregister_device_client(&mut client, "aabbcc".to_owned())
                .await
                .unwrap()
        );
        assert_eq!(
            status_client(&mut client).await.unwrap(),
            PushStatusDto {
                supported: false,
                configured: false,
                device_count: 0,
            }
        );

        let _ = shutdown.send(());
        let _ = handle.await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
