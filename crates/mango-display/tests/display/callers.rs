use mango_client::ClientError;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, Service};
use mango_display::family::{
    Action, Display, DisplayRequest, DisplayResponse, OwnerInput, Point, TabId, Target, WatchId,
};
use mango_protocol::RequestError;
use mango_protocol::bots::BotId;

use crate::support::{Harness, IDLE_NEVER, SESSION, agent};

const OWN_DISPLAY_ONLY: &str = "session 7 may use only its own display";
const OWNER_ONLY: &str =
    "only the owner may launch apps on, close, watch, control or resize a display";

fn refusal(result: Result<DisplayResponse, ClientError>) -> String {
    match result {
        Err(ClientError::Failure(RequestError::Refused(reason))) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn session_may_act_only_on_its_own_display() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    let mut session = harness.session_client().await;
    let refused = [
        (
            DisplayRequest::Act {
                target: agent(8),
                action: Action::Screenshot,
            },
            OWN_DISPLAY_ONLY,
        ),
        (
            DisplayRequest::Act {
                target: Target::Owner,
                action: Action::Screenshot,
            },
            OWN_DISPLAY_ONLY,
        ),
        (
            DisplayRequest::OpenUrl {
                target: agent(8),
                url: "about:blank".to_owned(),
                profile: None,
            },
            OWN_DISPLAY_ONLY,
        ),
        (
            DisplayRequest::Browser {
                target: Target::Owner,
                tab: None,
            },
            OWN_DISPLAY_ONLY,
        ),
        (
            DisplayRequest::Resize {
                target: agent(8),
                width: 800,
                height: 600,
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Resize {
                target: Target::Owner,
                width: 800,
                height: 600,
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Resize {
                target: Target::Agent(SESSION),
                width: 800,
                height: 600,
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::LaunchApp {
                target: Target::Agent(SESSION),
                app: "xterm.desktop".to_owned(),
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Close {
                target: Target::Agent(SESSION),
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Watch {
                target: Target::Agent(SESSION),
                tab: None,
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Control {
                watch: WatchId(1),
                take: true,
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Input {
                watch: WatchId(1),
                input: OwnerInput::PointerMove(Point { x: 1, y: 1 }),
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Inputs {
                watch: WatchId(1),
                inputs: vec![OwnerInput::PointerMove(Point { x: 1, y: 1 })],
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::CloseTab {
                target: Target::Agent(SESSION),
                tab: TabId(1),
            },
            OWNER_ONLY,
        ),
        (
            DisplayRequest::Navigate {
                target: Target::Agent(SESSION),
                tab: Some(TabId(1)),
                url: "https://example.com".to_owned(),
            },
            OWNER_ONLY,
        ),
    ];
    for (request, reason) in refused {
        assert_eq!(refusal(session.request::<Display>(request).await), reason);
    }
    assert!(matches!(
        session
            .request::<Display>(DisplayRequest::List)
            .await
            .unwrap(),
        DisplayResponse::Displays(_)
    ));

    if !harness.has_stack(false).await {
        return;
    }
    let acted = session
        .request::<Display>(DisplayRequest::Act {
            target: Target::Agent(SESSION),
            action: Action::Screenshot,
        })
        .await
        .unwrap();
    assert!(matches!(acted, DisplayResponse::Acted(_)));
    assert!(
        harness
            .displays()
            .await
            .iter()
            .all(|display| display.target == Target::Agent(SESSION))
    );
    drop(session);
    harness.close(Target::Agent(SESSION)).await;
}

#[tokio::test]
async fn a_bot_may_not_use_any_display() {
    let harness = Harness::start(IDLE_NEVER).await;
    let bot = Caller::Bot(BotId(1));
    for request in [
        DisplayRequest::List,
        DisplayRequest::Act {
            target: Target::Bot(BotId(1)),
            action: Action::Screenshot,
        },
    ] {
        assert_eq!(
            harness.service.authorize(bot, &request),
            Err(BOT_TOOLS_ONLY.to_owned())
        );
    }
}
