use mango_display::family::{Action, DisplayRequest, DisplayResponse, Point, Target};

use crate::support::{Harness, IDLE_NEVER, TestPage, agent};

#[tokio::test]
async fn first_action_creates_a_private_display() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    assert!(harness.displays().await.is_empty());

    let shot = harness.screenshot(agent(1)).await;

    assert_eq!((shot.width, shot.height), (1280, 800));
    let display = harness.display(agent(1)).await;
    assert!(display.slice.starts_with("mango-") && display.slice.ends_with("_s1.slice"));
    let xauthority = harness.state.join("displays/s1/xauthority");
    let mode = std::os::unix::fs::PermissionsExt::mode(
        &std::fs::metadata(xauthority).unwrap().permissions(),
    );
    assert_eq!(mode & 0o777, 0o600);
}

#[tokio::test]
async fn displays_are_isolated() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    for target in [agent(1), agent(2), Target::Owner] {
        harness
            .act(target, Action::MouseMove(Point { x: 10, y: 10 }))
            .await;
    }
    let first = harness.display(agent(1)).await;
    let second = harness.display(agent(2)).await;
    assert_ne!(first.number, second.number);
    assert_ne!(first.slice, second.slice);

    harness
        .act(agent(1), Action::MouseMove(Point { x: 700, y: 500 }))
        .await;
    assert_eq!(
        harness.open(agent(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;

    assert_eq!(harness.cursor(agent(1)).await, Point { x: 700, y: 500 });
    assert_eq!(harness.cursor(agent(2)).await, Point { x: 10, y: 10 });
    assert_eq!(harness.cursor(Target::Owner).await, Point { x: 10, y: 10 });
    assert!(harness.screenshot(agent(1)).await.lit_pixels() > 0);
    assert_eq!(harness.screenshot(agent(2)).await.lit_pixels(), 0);
    assert_eq!(harness.screenshot(Target::Owner).await.lit_pixels(), 0);
}

#[tokio::test]
async fn invalid_actions_are_refused() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    let outside = DisplayRequest::Act {
        target: agent(1),
        action: Action::MouseMove(Point { x: 1280, y: 0 }),
    };
    assert!(matches!(
        harness.request(outside).await,
        DisplayResponse::Error(mango_display::family::DisplayError::InvalidAction(_))
    ));
    let unknown = DisplayRequest::Act {
        target: agent(1),
        action: Action::Key {
            combo: "ctrl+nokey".to_owned(),
            repeat: 1,
        },
    };
    assert_eq!(
        harness.request(unknown).await,
        DisplayResponse::Error(mango_display::family::DisplayError::UnknownKey(
            "nokey".to_owned()
        ))
    );
}
