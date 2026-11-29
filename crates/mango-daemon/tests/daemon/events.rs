use std::net::Ipv4Addr;
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{EventSink, SendError, Service, Services};
use mango_protocol::{Family, FamilyId};
use tokio::sync::mpsc;

use crate::support::{Daemon, FakeIdentity};

const SEND_ATTEMPTS: usize = 500;
const SEND_RETRY: Duration = Duration::from_millis(10);

enum Ticker {}

impl Family for Ticker {
    const ID: FamilyId = FamilyId(u16::MAX);
    const VERSION: u16 = 1;
    type Request = ();
    type Response = String;
    type Event = u32;
}

struct TickerService {
    sinks: mpsc::UnboundedSender<EventSink<Ticker>>,
}

impl Service for TickerService {
    type Family = Ticker;

    async fn handle(&self, (): (), events: EventSink<Ticker>) -> String {
        self.sinks.send(events.clone()).unwrap();
        let early = events.clone();
        tokio::spawn(async move {
            early.send(1).await.unwrap();
            events.send(2).await.unwrap();
        });
        "started".to_owned()
    }
}

#[tokio::test]
async fn response_arrives_before_events_and_events_keep_their_order() {
    let (sinks, mut kept) = mpsc::unbounded_channel();
    let services = Services::new().with(TickerService { sinks }).unwrap();
    let daemon = Daemon::start(FakeIdentity::owner_at(Ipv4Addr::LOCALHOST), services).await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();

    let (response, mut events) = client.request_stream::<Ticker>(()).await.unwrap();
    assert_eq!(response, "started");
    assert_eq!(events.next().await.unwrap().unwrap(), 1);
    assert_eq!(events.next().await.unwrap().unwrap(), 2);

    drop(client);
    let sink = kept.recv().await.unwrap();
    for _ in 0..SEND_ATTEMPTS {
        if let Err(error) = sink.send(3).await {
            assert!(matches!(error, SendError::ChannelClosed));
            return;
        }
        tokio::time::sleep(SEND_RETRY).await;
    }
    panic!("events were still accepted after the client left");
}
