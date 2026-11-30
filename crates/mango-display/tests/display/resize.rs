use std::process::Command;

use mango_display::family::{Action, DisplayRequest, DisplayResponse, Point, Target, VideoFrame};

use crate::support::{
    Harness, IDLE_NEVER, TempDir, agent, chrome_window_sizes, randr_mode_count, wait_until,
};
use crate::video::frames_while_moving;

const FRAMES_AFTER_RESIZE: usize = 90;

fn resized(width: u16, height: u16) -> DisplayResponse {
    DisplayResponse::Resized { width, height }
}

async fn resize(harness: &mut Harness, target: Target, width: u16, height: u16) -> DisplayResponse {
    harness
        .request(DisplayRequest::Resize {
            target,
            width,
            height,
        })
        .await
}

async fn screen_size(harness: &mut Harness, target: Target) -> (u32, u32) {
    let shot = harness.screenshot(target).await;
    (shot.width, shot.height)
}

#[tokio::test]
async fn resize_sets_the_size_screenshots_report() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    assert_eq!(screen_size(&mut harness, agent(1)).await, (1280, 800));

    assert_eq!(
        resize(&mut harness, agent(1), 1000, 700).await,
        resized(1000, 700)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (1000, 700));
    assert_eq!(
        resize(&mut harness, agent(1), 1600, 1000).await,
        resized(1600, 1000)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (1600, 1000));
    assert_eq!(
        resize(&mut harness, agent(1), 1001, 701).await,
        resized(1000, 700)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 100, 100).await,
        resized(320, 200)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 1440, 900).await,
        resized(1440, 900)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 900, 1000).await,
        resized(900, 1000)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (900, 1000));
    assert_eq!(
        resize(&mut harness, agent(1), 5000, 5000).await,
        resized(1600, 1600)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 3000, 1000).await,
        resized(2560, 852)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 5120, 3200).await,
        resized(2560, 1600)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (2560, 1600));
}

#[tokio::test]
async fn resize_starts_a_closed_display_at_the_asked_size() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    assert_eq!(
        resize(&mut harness, agent(1), 900, 600).await,
        resized(900, 600)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (900, 600));
}

#[tokio::test]
async fn size_is_kept_after_a_daemon_restart() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    assert_eq!(
        resize(&mut harness, agent(1), 1000, 700).await,
        resized(1000, 700)
    );

    harness.restart(IDLE_NEVER).await;

    assert_eq!(screen_size(&mut harness, agent(1)).await, (1000, 700));
    assert_eq!(
        resize(&mut harness, agent(1), 1200, 900).await,
        resized(1200, 900)
    );
    assert_eq!(screen_size(&mut harness, agent(1)).await, (1200, 900));
}

#[tokio::test]
async fn a_watcher_gets_frames_of_the_new_size() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut watcher = harness.watch(agent(1)).await;
    frames_while_moving(&mut harness, agent(1), &mut watcher, 3).await;

    assert_eq!(
        resize(&mut harness, agent(1), 960, 600).await,
        resized(960, 600)
    );
    let frames =
        frames_while_moving(&mut harness, agent(1), &mut watcher, FRAMES_AFTER_RESIZE).await;

    let sizes = decoded_sizes(&frames);
    assert_eq!(
        sizes.last().map(String::as_str),
        Some("960,600"),
        "{sizes:?}"
    );
}

#[tokio::test]
async fn the_same_size_again_keeps_the_watcher_streaming() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut watcher = harness.watch(agent(1)).await;
    assert_eq!(
        resize(&mut harness, agent(1), 1000, 700).await,
        resized(1000, 700)
    );
    frames_while_moving(&mut harness, agent(1), &mut watcher, 3).await;

    assert_eq!(
        resize(&mut harness, agent(1), 1000, 700).await,
        resized(1000, 700)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 1001, 701).await,
        resized(1000, 700)
    );

    harness
        .act(agent(1), Action::MouseMove(Point { x: 600, y: 500 }))
        .await;
    frames_while_moving(&mut harness, agent(1), &mut watcher, 3).await;
    assert_eq!(screen_size(&mut harness, agent(1)).await, (1000, 700));
}

#[tokio::test]
async fn resizing_keeps_no_unused_modes() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let number = harness.display(agent(1)).await.number;
    let modes = randr_mode_count(&harness.state, agent(1), number);

    for width in [700, 800, 900, 1000, 1100] {
        assert_eq!(
            resize(&mut harness, agent(1), width, 600).await,
            resized(width, 600)
        );
    }
    assert_eq!(
        resize(&mut harness, agent(1), 2560, 1600).await,
        resized(2560, 1600)
    );
    assert_eq!(
        resize(&mut harness, agent(1), 1280, 800).await,
        resized(1280, 800)
    );

    assert_eq!(randr_mode_count(&harness.state, agent(1), number), modes);
}

#[tokio::test]
async fn a_full_screen_chrome_window_follows_the_display_size() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: None,
            })
            .await,
        DisplayResponse::Opened
    );
    let number = harness.display(agent(1)).await.number;
    let [(width, height)] = chrome_window_sizes(&harness.state, agent(1), number)[..] else {
        panic!("one Chrome window expected");
    };
    assert!((1279..=1280).contains(&width) && (799..=800).contains(&height));

    assert_eq!(
        resize(&mut harness, agent(1), 1000, 640).await,
        resized(1000, 640)
    );
    wait_until(|| chrome_window_sizes(&harness.state, agent(1), number) == [(1000, 640)]).await;
    assert_eq!(
        resize(&mut harness, agent(1), 1440, 900).await,
        resized(1440, 900)
    );
    wait_until(|| chrome_window_sizes(&harness.state, agent(1), number) == [(1440, 900)]).await;
}

fn decoded_sizes(frames: &[VideoFrame]) -> Vec<String> {
    let first_key = frames.iter().position(|frame| frame.key).unwrap();
    let dir = TempDir::new();
    let path = dir.path().join("resized.h264");
    let stream: Vec<u8> = frames[first_key..]
        .iter()
        .flat_map(|frame| frame.data.clone())
        .collect();
    std::fs::write(&path, stream).unwrap();
    let probe = Command::new("ffprobe")
        .args(["-v", "error", "-f", "h264"])
        .args(["-show_entries", "frame=width,height"])
        .args(["-of", "csv=p=0"])
        .arg(&path)
        .output()
        .unwrap();
    assert!(
        probe.status.success(),
        "{}",
        String::from_utf8_lossy(&probe.stderr)
    );
    String::from_utf8(probe.stdout)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}
