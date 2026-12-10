use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mango_client::Client;
use mango_protocol::bus::{Bus, BusRequest, BusResponse};
use mango_protocol::session::{
    AgentState, Session, SessionId, SessionRequest, SessionResponse, TimelineEvent,
};
use mango_vault::{Entry, Password, Vault, VaultRequest, VaultResponse};

use super::{Daemon, Host, within};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::place::{CommandError, Places, SessionState};
use crate::timeline::{self, TimelineEntryDto, TimelineEventDto};

const STEP: Duration = Duration::from_millis(5);

fn places(host: &Host, place: PlaceId) -> Places {
    let config = PlaceConfig {
        id: place,
        label: "test".to_owned(),
        target: Ok(Target::Unix(host.socket())),
    };
    Places::start(
        vec![config],
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &PlaceId| {}),
    )
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

async fn next_ms() {
    let stamped = now_ms();
    while now_ms() <= stamped {
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

async fn report(client: &mut Client, session: SessionId, state: AgentState, text: Option<&str>) {
    let response = client
        .request::<Session>(SessionRequest::Status {
            session,
            state,
            text: text.map(str::to_owned),
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);
}

async fn send(client: &mut Client, from: Option<SessionId>, to: SessionId, text: &str) {
    let response = client
        .request::<Bus>(BusRequest::Send {
            from,
            to,
            tree: false,
            text: text.to_owned(),
        })
        .await
        .unwrap();
    assert!(matches!(response, BusResponse::Sent(_)), "{response:?}");
}

async fn reveal(client: &mut Client, session: Option<SessionId>) {
    let response = client
        .request::<Vault>(VaultRequest::Reveal {
            name: "github".to_owned(),
            session,
        })
        .await
        .unwrap();
    assert!(matches!(response, VaultResponse::Entry(_)), "{response:?}");
}

async fn stored(client: &mut Client, session: SessionId, rows: usize) {
    within(async {
        loop {
            let response = client
                .request::<Session>(SessionRequest::Timeline { session, last: 500 })
                .await
                .unwrap();
            if matches!(&response, SessionResponse::Timeline(entries) if entries.len() == rows) {
                return;
            }
            tokio::time::sleep(STEP).await;
        }
    })
    .await;
}

fn kinds(entries: &[TimelineEntryDto]) -> Vec<&TimelineEventDto> {
    entries.iter().map(|entry| &entry.event).collect()
}

async fn lists_every_kind_in_order(place: PlaceId) {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let agent = host.create("exec cat").await;
    let other = host.create("exec cat").await;
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    let added = client
        .request::<Vault>(VaultRequest::Add(Entry {
            name: "github".to_owned(),
            user: "me".to_owned(),
            password: Password::new("gh-hunter2".to_owned()),
            note: String::new(),
        }))
        .await
        .unwrap();
    assert_eq!(added, VaultResponse::Stored);

    report(&mut client, agent, AgentState::Working, Some("tests")).await;
    next_ms().await;
    send(&mut client, None, agent, "please review").await;
    next_ms().await;
    reveal(&mut client, Some(agent)).await;
    reveal(&mut client, None).await;
    let unlisted = SessionId(other.0 + 1);
    reveal(&mut client, Some(unlisted)).await;
    stored(&mut client, agent, 2).await;
    next_ms().await;
    daemon.record(unlisted, TimelineEvent::Computer("click".to_owned()));
    daemon.record(
        agent,
        TimelineEvent::Computer("open https://example.com/docs".to_owned()),
    );
    stored(&mut client, agent, 3).await;
    next_ms().await;
    send(&mut client, Some(agent), other, "done reviewing").await;
    next_ms().await;
    report(&mut client, agent, AgentState::Waiting, None).await;
    report(&mut client, other, AgentState::Working, None).await;

    let places = places(&host, place.clone());
    let connector = places.connector(place).unwrap();
    let entries = within(timeline::timeline(&connector, agent)).await.unwrap();

    assert_eq!(
        kinds(&entries),
        vec![
            &TimelineEventDto::Status {
                state: SessionState::Working,
                text: Some("tests".to_owned()),
            },
            &TimelineEventDto::Message {
                from: None,
                to: agent.0,
                text: "please review".to_owned(),
            },
            &TimelineEventDto::Secret {
                name: "github".to_owned(),
            },
            &TimelineEventDto::Computer {
                action: "open https://example.com/docs".to_owned(),
            },
            &TimelineEventDto::Message {
                from: Some(agent.0),
                to: other.0,
                text: "done reviewing".to_owned(),
            },
            &TimelineEventDto::Status {
                state: SessionState::Waiting,
                text: None,
            },
        ]
    );
    assert!(
        entries
            .windows(2)
            .all(|pair| pair[0].at_ms <= pair[1].at_ms)
    );
    let sent_to_the_webview = serde_json::to_string(&entries).unwrap();
    assert!(
        !sent_to_the_webview.contains("hunter2"),
        "{sent_to_the_webview}"
    );
    assert!(
        sent_to_the_webview.contains(r#""kind":"secret","name":"github""#),
        "{sent_to_the_webview}"
    );
    assert!(
        sent_to_the_webview
            .contains(r#""kind":"computer","action":"open https://example.com/docs""#),
        "{sent_to_the_webview}"
    );
    let unknown = within(timeline::timeline(&connector, unlisted)).await;
    assert!(matches!(unknown, Err(CommandError::NotFound(id)) if id == unlisted));
    assert_eq!(host.create("exec cat").await, unlisted);
    let later = within(timeline::timeline(&connector, unlisted))
        .await
        .unwrap();
    assert!(later.is_empty(), "{later:?}");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn timeline_lists_every_kind_in_order_for_host() {
    lists_every_kind_in_order(PlaceId::host()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn timeline_lists_every_kind_in_order_for_local() {
    lists_every_kind_in_order(PlaceId::local()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn timeline_of_an_exited_done_agent_keeps_its_messages() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let agent = host.create("read line").await;
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    report(&mut client, agent, AgentState::Working, None).await;
    next_ms().await;
    send(&mut client, None, agent, "finish up").await;
    next_ms().await;
    let input = client
        .request::<Session>(SessionRequest::Input {
            session: agent,
            bytes: b"\n".to_vec(),
        })
        .await
        .unwrap();
    assert_eq!(input, SessionResponse::Accepted);
    within(async {
        loop {
            let SessionResponse::Sessions(sessions) = client
                .request::<Session>(SessionRequest::List)
                .await
                .unwrap()
            else {
                panic!("list failed");
            };
            if sessions
                .iter()
                .any(|info| info.id == agent && info.pid == 0)
            {
                return;
            }
            tokio::time::sleep(STEP).await;
        }
    })
    .await;

    let places = places(&host, PlaceId::local());
    let connector = places.connector(PlaceId::local()).unwrap();
    let entries = within(timeline::timeline(&connector, agent)).await.unwrap();

    assert_eq!(
        kinds(&entries),
        vec![
            &TimelineEventDto::Status {
                state: SessionState::Working,
                text: None,
            },
            &TimelineEventDto::Message {
                from: None,
                to: agent.0,
                text: "finish up".to_owned(),
            },
            &TimelineEventDto::Status {
                state: SessionState::Done,
                text: None,
            },
        ]
    );
    daemon.stop().await;
}
