use mango_client::ClientError;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, Service};
use mango_display::family::{
    Action, Display, DisplayError, DisplayRequest, DisplayResponse, OwnerInput, Point, Target,
    WatchId,
};
use mango_protocol::RequestError;
use mango_protocol::bots::BotId;
use mango_protocol::session::SessionId;

use crate::support::{Harness, IDLE_NEVER, SESSION, agent};

const OWN_DISPLAY_ONLY: &str = "session 7 may use only its own display";
const OWNER_ONLY: &str =
    "only the owner may launch apps on, close, watch, control or resize a display";
const NOT_ALLOWED: &str =
    "the owner has not allowed session 7 on the desktop: mango desktop allow 7";
const NO_DESKTOP: &str = "this machine has no desktop display";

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

#[tokio::test]
async fn a_session_acts_on_the_desktop_only_as_itself_while_the_owner_allows_it() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    let mut session = harness.session_client().await;
    let screenshot = |session| DisplayRequest::DesktopAct {
        session,
        action: Action::Screenshot,
    };
    let refused = [
        (screenshot(SESSION), NOT_ALLOWED),
        (screenshot(SessionId(8)), "session 7 may act only as itself"),
        (
            DisplayRequest::AllowDesktop {
                session: SESSION,
                allowed: true,
            },
            "only the owner may allow the desktop or ask for its permissions",
        ),
        (
            DisplayRequest::AskDesktopPermissions,
            "only the owner may allow the desktop or ask for its permissions",
        ),
        (
            DisplayRequest::Act {
                target: Target::Desktop,
                action: Action::Screenshot,
            },
            OWN_DISPLAY_ONLY,
        ),
        (
            DisplayRequest::Watch {
                target: Target::Desktop,
            },
            OWNER_ONLY,
        ),
    ];
    for (request, reason) in refused {
        assert_eq!(refusal(session.request::<Display>(request).await), reason);
    }

    let allow = |allowed| DisplayRequest::AllowDesktop {
        session: SESSION,
        allowed,
    };
    assert_eq!(
        harness.request(allow(true)).await,
        DisplayResponse::DesktopAllowed
    );
    assert_eq!(
        session
            .request::<Display>(screenshot(SESSION))
            .await
            .unwrap(),
        DisplayResponse::Error(DisplayError::Unavailable(NO_DESKTOP.to_owned()))
    );
    assert_eq!(
        session
            .request::<Display>(DisplayRequest::DesktopOpenUrl {
                session: SESSION,
                url: "-a Terminal".to_owned(),
            })
            .await
            .unwrap(),
        DisplayResponse::Error(DisplayError::InvalidAction(
            "not an http or https URL: -a Terminal".to_owned()
        ))
    );
    assert_eq!(
        harness.request(allow(false)).await,
        DisplayResponse::DesktopAllowed
    );
    assert_eq!(
        refusal(session.request::<Display>(screenshot(SESSION)).await),
        NOT_ALLOWED
    );

    assert_eq!(
        harness.request(allow(true)).await,
        DisplayResponse::DesktopAllowed
    );
    harness.service.forget_session(SESSION);
    assert_eq!(
        refusal(session.request::<Display>(screenshot(SESSION)).await),
        NOT_ALLOWED
    );
    assert!(harness.recorded().is_empty());
}

#[tokio::test]
async fn a_linux_daemon_has_no_desktop() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    let no_desktop = DisplayResponse::Error(DisplayError::Unavailable(NO_DESKTOP.to_owned()));
    for request in [
        DisplayRequest::Act {
            target: Target::Desktop,
            action: Action::Screenshot,
        },
        DisplayRequest::Watch {
            target: Target::Desktop,
        },
        DisplayRequest::AskDesktopPermissions,
    ] {
        assert_eq!(harness.request(request).await, no_desktop);
    }
    assert_eq!(
        harness
            .request(DisplayRequest::Close {
                target: Target::Desktop
            })
            .await,
        DisplayResponse::Error(DisplayError::InvalidAction(
            "the desktop cannot be closed or given a browser".to_owned()
        ))
    );
}
