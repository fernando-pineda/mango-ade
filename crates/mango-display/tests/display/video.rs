use std::process::Command;
use std::time::{Duration, Instant};

use mango_client::Client;
use mango_display::Look;
use mango_display::family::{
    Action, ActionOutput, Display, DisplayError, DisplayEvent, DisplayRequest, DisplayResponse,
    OwnerInput, Point, PointerButton, ScrollDirection, Target, VideoFrame, WatchId,
};

use crate::browser::{BODY, FIELD, click, open_page};
use crate::support::{
    Harness, IDLE_NEVER, TempDir, TestPage, Watcher, agent, bot, cgroup_of, encoders_in, pids_in,
    pointer_mask, wait_until,
};
use mango_protocol::bots::{BrowserStep, FlowCommand};

const FRAMES: usize = 12;
const IDLE_SHORT: Duration = Duration::from_secs(2);
const PAUSED: Duration = Duration::from_millis(500);
const SETTLE: Duration = Duration::from_millis(300);
const AGENT_POINT: Point = Point { x: 300, y: 200 };
const OWNER_POINT: Point = Point { x: 640, y: 400 };
const SHIFT_L: u32 = 0xffe1;
const SLASH: u32 = 0x2f;
const SPACE: u32 = 0x20;
const UPPER_A: u32 = 0x41;
const LOWER_A: u32 = 0x61;
const HOLD_MS: u32 = 4000;
const RESUME_LIMIT: Duration = Duration::from_secs(5);
const BUTTON1_MASK: u16 = 1 << 8;
const SHIFT_MASK: u16 = 1;
const COST_WINDOW: Duration = Duration::from_secs(10);
const MOTION_STEP: Duration = Duration::from_millis(50);
const FAST_MOTION_STEP: Duration = Duration::from_millis(4);
const LATENCY_SAMPLES: usize = 30;
const USER_HZ: f64 = 100.0;
const GOP_FRAMES: usize = 60;
const SCROLL_NOTCHES: usize = 3;
const INPUT_SAMPLES: usize = 500;

#[tokio::test]
async fn watcher_frames_decode_as_h264() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut watcher = harness.watch(agent(1)).await;

    let frames = frames_while_moving(&mut harness, agent(1), &mut watcher, FRAMES).await;

    assert!(frames[0].key);
    let dir = TempDir::new();
    let path = dir.path().join("watch.h264");
    let stream: Vec<u8> = frames.iter().flat_map(|frame| frame.data.clone()).collect();
    std::fs::write(&path, stream).unwrap();
    let probe = Command::new("ffprobe")
        .args(["-v", "error", "-f", "h264", "-count_frames"])
        .args([
            "-show_entries",
            "stream=codec_name,width,height,nb_read_frames",
        ])
        .args(["-of", "csv=p=0"])
        .arg(&path)
        .output()
        .unwrap();
    assert!(
        probe.status.success(),
        "{}",
        String::from_utf8_lossy(&probe.stderr)
    );
    assert_eq!(
        String::from_utf8(probe.stdout).unwrap().trim(),
        format!("h264,1280,800,{FRAMES}")
    );
}

#[tokio::test]
async fn a_still_screen_keeps_streaming_key_frames() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut watcher = harness.watch(agent(1)).await;
    assert!(watcher.frame().await.key);
    while !watcher.frame().await.key {}

    let mut between_keys = 1;
    while !watcher.frame().await.key {
        between_keys += 1;
    }

    assert!(
        between_keys <= GOP_FRAMES,
        "{between_keys} frames between key frames"
    );
}

#[tokio::test]
async fn encoder_runs_only_while_watched() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    assert!(encoders_in(&cgroup).is_empty());

    let mut first = harness.watch(agent(1)).await;
    frames_while_moving(&mut harness, agent(1), &mut first, 3).await;
    assert_eq!(encoders_in(&cgroup).len(), 1);
    let mut second = harness.watch(agent(1)).await;
    assert!(second.frame().await.key);
    assert_eq!(encoders_in(&cgroup).len(), 1);

    drop(first);
    tokio::time::sleep(SETTLE).await;
    assert_eq!(encoders_in(&cgroup).len(), 1);
    drop(second);
    wait_until(|| encoders_in(&cgroup).is_empty()).await;

    let mut third = harness.watch(agent(1)).await;
    third.frame().await;
    harness.close(agent(1)).await;
    loop {
        match third.next().await {
            DisplayEvent::Ended => break,
            DisplayEvent::Page(_) => {}
            other => panic!("expected Ended, got {other:?}"),
        }
    }
    assert!(encoders_in(&cgroup).is_empty());
}

#[tokio::test]
async fn take_control_pauses_agent_input_until_release() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    assert_eq!(
        control(&mut owner, watcher.id, true).await,
        DisplayResponse::Controlled
    );

    let agent_move = spawn_agent_move(&harness, AGENT_POINT).await;
    tokio::time::sleep(PAUSED).await;
    assert!(!agent_move.is_finished());
    assert_eq!(
        input(&mut owner, watcher.id, OwnerInput::PointerMove(OWNER_POINT)).await,
        DisplayResponse::Delivered
    );
    assert_eq!(harness.cursor(agent(1)).await, OWNER_POINT);
    let rival = harness.watch(agent(1)).await;
    assert_eq!(
        control(&mut owner, rival.id, true).await,
        DisplayResponse::Error(DisplayError::ControlHeld(watcher.id))
    );

    assert_eq!(
        control(&mut owner, watcher.id, false).await,
        DisplayResponse::Released
    );
    assert_eq!(
        agent_move.await.unwrap(),
        DisplayResponse::Acted(ActionOutput::Done)
    );
    assert_eq!(harness.cursor(agent(1)).await, AGENT_POINT);
}

#[tokio::test]
async fn take_control_pauses_browser_act_until_release() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut page = TestPage::serve().await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;
    let snapshot = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let field = snapshot
        .lines()
        .find(|line| line.contains(" textbox"))
        .and_then(|line| line.split_whitespace().next())
        .unwrap_or_else(|| panic!("no textbox in {snapshot}"))
        .to_owned();
    let watcher = harness.watch(bot(1)).await;
    let mut owner = harness.another_client().await;
    assert_eq!(
        control(&mut owner, watcher.id, true).await,
        DisplayResponse::Controlled
    );

    let service = harness.service.clone();
    let acting = tokio::spawn(async move {
        service
            .browser_act(
                bot(1),
                &[BrowserStep::Fill {
                    element: field,
                    value: "after release".to_owned(),
                }],
            )
            .await
    });
    tokio::time::sleep(PAUSED).await;
    assert!(!acting.is_finished());
    assert_eq!(
        control(&mut owner, watcher.id, false).await,
        DisplayResponse::Released
    );
    acting.await.unwrap().unwrap();
    page.expect("input", "after release").await;
}

#[tokio::test]
async fn take_control_pauses_a_flow_replay_until_release() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let mut page = TestPage::serve().await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;
    let snapshot = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let field = snapshot
        .lines()
        .find(|line| line.contains(" textbox"))
        .and_then(|line| line.split_whitespace().next())
        .unwrap_or_else(|| panic!("no textbox in {snapshot}"))
        .to_owned();
    let params =
        |text: &str| std::collections::BTreeMap::from([("text".to_owned(), text.to_owned())]);
    harness
        .service
        .browser_flow(
            bot(1),
            &FlowCommand::Save {
                name: "note".to_owned(),
                steps: vec![BrowserStep::Fill {
                    element: field,
                    value: "{{text}}".to_owned(),
                }],
                params: params("saved"),
            },
        )
        .await
        .unwrap();
    page.expect("input", "saved").await;
    let watcher = harness.watch(bot(1)).await;
    let mut owner = harness.another_client().await;
    assert_eq!(
        control(&mut owner, watcher.id, true).await,
        DisplayResponse::Controlled
    );

    let service = harness.service.clone();
    let replaying = tokio::spawn(async move {
        service
            .browser_flow(
                bot(1),
                &FlowCommand::Run {
                    name: "note".to_owned(),
                    params: params("after release"),
                },
            )
            .await
    });
    tokio::time::sleep(PAUSED).await;
    assert!(!replaying.is_finished());
    assert_eq!(
        control(&mut owner, watcher.id, false).await,
        DisplayResponse::Released
    );
    let ran = replaying.await.unwrap().unwrap();
    assert!(ran.starts_with("ran flow \"note\": 1 steps in "), "{ran}");
    page.expect("input", "after release").await;
}

#[tokio::test]
async fn disconnect_releases_control_and_pressed_input() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let watcher = harness.watch(agent(1)).await;
    let number = harness.display(agent(1)).await.number;
    let mut owner = harness.another_client().await;
    control(&mut owner, watcher.id, true).await;
    let presses = [
        OwnerInput::Button {
            button: PointerButton::Left,
            pressed: true,
        },
        OwnerInput::Key {
            keysym: SHIFT_L,
            pressed: true,
        },
    ];
    for press in presses {
        assert_eq!(
            input(&mut owner, watcher.id, press).await,
            DisplayResponse::Delivered
        );
    }
    assert_eq!(
        pointer_mask(&harness.state, agent(1), number) & (BUTTON1_MASK | SHIFT_MASK),
        BUTTON1_MASK | SHIFT_MASK
    );
    let agent_move = spawn_agent_move(&harness, AGENT_POINT).await;

    drop(watcher);

    assert_eq!(
        agent_move.await.unwrap(),
        DisplayResponse::Acted(ActionOutput::Done)
    );
    assert_eq!(
        pointer_mask(&harness.state, agent(1), number) & (BUTTON1_MASK | SHIFT_MASK),
        0
    );
}

#[tokio::test]
async fn pending_take_of_a_departed_watcher_does_not_pause_the_agent() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let watcher = harness.watch(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let mut holder = harness.another_client().await;
    let hold = tokio::spawn(async move {
        act(
            &mut holder,
            agent(1),
            Action::HoldKey {
                combo: "a".to_owned(),
                duration_ms: HOLD_MS,
            },
        )
        .await;
    });
    tokio::time::sleep(SETTLE).await;
    let mut owner = harness.another_client().await;
    let watch = watcher.id;
    let take = tokio::spawn(async move { control(&mut owner, watch, true).await });
    tokio::time::sleep(SETTLE).await;

    let mut again = harness.another_client().await;
    assert_eq!(
        control(&mut again, watch, true).await,
        DisplayResponse::Error(DisplayError::ControlHeld(watch))
    );
    let rival = harness.watch(agent(1)).await;
    let mut rival_owner = harness.another_client().await;
    assert_eq!(
        control(&mut rival_owner, rival.id, true).await,
        DisplayResponse::Error(DisplayError::ControlHeld(watch))
    );
    drop(rival);
    drop(watcher);
    wait_until(|| encoders_in(&cgroup).is_empty()).await;
    assert!(!hold.is_finished());
    hold.await.unwrap();
    take.await.unwrap();

    let agent_move = spawn_agent_move(&harness, AGENT_POINT).await;
    assert_eq!(
        tokio::time::timeout(RESUME_LIMIT, agent_move)
            .await
            .expect("agent input stayed paused")
            .unwrap(),
        DisplayResponse::Acted(ActionOutput::Done)
    );
}

#[tokio::test]
async fn restart_stops_an_encoder_left_by_an_earlier_run() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let slice = harness.display(agent(1)).await.slice;
    let stem = slice.trim_end_matches(".slice");
    let mut leftover = Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect"])
        .arg(format!("--slice={slice}"))
        .arg(format!("--unit={stem}-video-leftover"))
        .args(["--", "sleep", "300"])
        .spawn()
        .unwrap();
    let cgroup = cgroup_of(&slice);
    wait_until(|| pids_in(&cgroup).contains(&leftover.id())).await;

    harness.restart(IDLE_NEVER).await;

    assert_eq!(harness.display(agent(1)).await.slice, slice);
    wait_until(|| leftover.try_wait().unwrap().is_some()).await;
}

#[tokio::test]
async fn owner_keys_type_their_keysym_whatever_shift_is_held() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await || !harness.has_video_stack().await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    harness.act(agent(1), Action::LeftClick(click(FIELD))).await;
    page.expect("click", "640,100").await;
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    control(&mut owner, watcher.id, true).await;

    let mut strokes = vec![(SHIFT_L, true)];
    for keysym in [SLASH, UPPER_A, SPACE] {
        strokes.extend([(keysym, true), (keysym, false)]);
    }
    strokes.push((SHIFT_L, false));
    for keysym in [UPPER_A, LOWER_A] {
        strokes.extend([(keysym, true), (keysym, false)]);
    }
    for (keysym, pressed) in strokes {
        assert_eq!(
            input(&mut owner, watcher.id, OwnerInput::Key { keysym, pressed }).await,
            DisplayResponse::Delivered
        );
    }

    page.expect("keydown", "shift+ ").await;
    page.expect("input", "/A Aa").await;
}

#[tokio::test]
async fn owner_text_types_at_and_pasted_text_while_modifiers_are_held() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await || !harness.has_video_stack().await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    harness.act(agent(1), Action::LeftClick(click(FIELD))).await;
    page.expect("click", "640,100").await;
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    control(&mut owner, watcher.id, true).await;

    for step in [
        OwnerInput::Key {
            keysym: 0xffe9,
            pressed: true,
        },
        OwnerInput::Text("@".to_owned()),
        OwnerInput::Key {
            keysym: 0xffe9,
            pressed: false,
        },
        OwnerInput::Key {
            keysym: 0xffe3,
            pressed: true,
        },
        OwnerInput::Text("user@example.com".to_owned()),
        OwnerInput::Key {
            keysym: 0xffe3,
            pressed: false,
        },
    ] {
        assert_eq!(
            input(&mut owner, watcher.id, step).await,
            DisplayResponse::Delivered
        );
    }

    page.expect("input", "@user@example.com").await;
}

#[tokio::test]
async fn owner_inputs_in_one_request_click_then_scroll_in_order() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await || !harness.has_video_stack().await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    control(&mut owner, watcher.id, true).await;
    let notch = vec![
        OwnerInput::PointerMove(BODY),
        OwnerInput::Scroll(ScrollDirection::Down),
    ];
    assert_eq!(
        inputs(&mut owner, watcher.id, notch).await,
        DisplayResponse::Delivered
    );
    let step = page.next_value("scrollend").await;
    let (_, step) = step.split_once(',').unwrap();
    let step: u32 = step.parse().unwrap();
    assert!(step > 0);
    let mut batch = vec![
        OwnerInput::Button {
            button: PointerButton::Left,
            pressed: true,
        },
        OwnerInput::Button {
            button: PointerButton::Left,
            pressed: false,
        },
    ];
    batch.extend(std::iter::repeat_n(
        OwnerInput::Scroll(ScrollDirection::Down),
        SCROLL_NOTCHES,
    ));

    assert_eq!(
        inputs(&mut owner, watcher.id, batch).await,
        DisplayResponse::Delivered
    );

    page.expect("click", "640,600").await;
    let notches = u32::try_from(SCROLL_NOTCHES).unwrap() + 1;
    page.expect("scrollend", &format!("0,{}", step * notches))
        .await;
}

#[tokio::test]
async fn input_requires_control_and_a_known_watch() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_video_stack().await {
        return;
    }
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    let unknown = WatchId(watcher.id.0 + 1000);

    assert_eq!(
        input(&mut owner, watcher.id, OwnerInput::PointerMove(OWNER_POINT)).await,
        DisplayResponse::Error(DisplayError::NotInControl(watcher.id))
    );
    assert_eq!(
        inputs(
            &mut owner,
            watcher.id,
            vec![OwnerInput::PointerMove(OWNER_POINT)]
        )
        .await,
        DisplayResponse::Error(DisplayError::NotInControl(watcher.id))
    );
    assert_eq!(
        input(&mut owner, unknown, OwnerInput::PointerMove(OWNER_POINT)).await,
        DisplayResponse::Error(DisplayError::UnknownWatch(unknown))
    );
    assert_eq!(
        control(&mut owner, unknown, true).await,
        DisplayResponse::Error(DisplayError::UnknownWatch(unknown))
    );
    assert_eq!(
        control(&mut owner, watcher.id, false).await,
        DisplayResponse::Error(DisplayError::NotInControl(watcher.id))
    );
    control(&mut owner, watcher.id, true).await;
    let outside = OwnerInput::PointerMove(Point { x: 1280, y: 0 });
    assert!(matches!(
        input(&mut owner, watcher.id, outside).await,
        DisplayResponse::Error(DisplayError::InvalidAction(_))
    ));
}

#[tokio::test]
async fn watcher_counts_as_activity() {
    let mut harness = Harness::start(IDLE_SHORT).await;
    if !harness.has_video_stack().await {
        return;
    }
    let watcher = harness.watch(agent(1)).await;

    tokio::time::sleep(IDLE_SHORT * 2).await;
    assert!(is_open(&mut harness, agent(1)).await);

    drop(watcher);
    tokio::time::sleep(IDLE_SHORT * 2).await;
    assert!(!is_open(&mut harness, agent(1)).await);
}

#[tokio::test]
#[ignore = "measurement, run by hand with --nocapture"]
async fn video_cost() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    assert!(harness.has_video_stack().await);
    harness.screenshot(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    println!(
        "unwatched: {} encoder processes",
        encoders_in(&cgroup).len()
    );

    let mut watcher = harness.watch(agent(1)).await;
    watcher.frame().await;
    let encoder = encoders_in(&cgroup)[0];
    watcher.drain_frames();
    let static_cpu = cpu_percent(encoder, async {
        tokio::time::sleep(COST_WINDOW).await;
    })
    .await;
    println!(
        "watched, static screen: {static_cpu:.1}% of one core, {}",
        tally(&watcher.drain_frames())
    );

    let mut mover = harness.another_client().await;
    let moving_cpu = cpu_percent(encoder, async {
        let started = Instant::now();
        let mut step = 0;
        while started.elapsed() < COST_WINDOW {
            act(&mut mover, agent(1), Action::MouseMove(wiggle(step))).await;
            step += 1;
            tokio::time::sleep(MOTION_STEP).await;
        }
    })
    .await;
    println!(
        "watched, pointer moving every 50 ms: {moving_cpu:.1}% of one core, {}",
        tally(&watcher.drain_frames())
    );

    let busy_cpu = cpu_percent(encoder, async {
        let started = Instant::now();
        let mut step = 0;
        while started.elapsed() < COST_WINDOW {
            act(&mut mover, agent(1), Action::MouseMove(wiggle(step))).await;
            step += 1;
            tokio::time::sleep(FAST_MOTION_STEP).await;
        }
    })
    .await;
    println!(
        "watched, pointer moving every 4 ms: {busy_cpu:.1}% of one core, {}",
        tally(&watcher.drain_frames())
    );

    tokio::time::sleep(SETTLE).await;
    watcher.drain_frames();
    let mut latencies = Vec::with_capacity(LATENCY_SAMPLES);
    for step in 0..LATENCY_SAMPLES {
        let sent = Instant::now();
        act(&mut mover, agent(1), Action::MouseMove(wiggle(step))).await;
        watcher.frame().await;
        latencies.push(sent.elapsed());
        tokio::time::sleep(SETTLE).await;
        watcher.drain_frames();
    }
    latencies.sort();
    println!(
        "input to frame event: median {:?}, p95 {:?}",
        latencies[LATENCY_SAMPLES / 2],
        latencies[LATENCY_SAMPLES * 95 / 100]
    );
}

#[tokio::test]
#[ignore = "measurement, run by hand with --nocapture"]
async fn input_cost() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    assert!(harness.has_video_stack().await);
    let watcher = harness.watch(agent(1)).await;
    let mut owner = harness.another_client().await;
    control(&mut owner, watcher.id, true).await;
    let moves: Vec<OwnerInput> = (0..INPUT_SAMPLES)
        .map(|step| OwnerInput::PointerMove(wiggle(step)))
        .collect();

    let started = Instant::now();
    for owner_input in moves.clone() {
        input(&mut owner, watcher.id, owner_input).await;
    }
    let serial = started.elapsed();
    let started = Instant::now();
    inputs(&mut owner, watcher.id, moves).await;
    let batched = started.elapsed();

    let rate = |elapsed: Duration| {
        f64::from(u32::try_from(INPUT_SAMPLES).unwrap()) / elapsed.as_secs_f64()
    };
    println!(
        "{INPUT_SAMPLES} pointer moves: one request each {serial:?} ({:.0}/s), one batch {batched:?} ({:.0}/s)",
        rate(serial),
        rate(batched)
    );
}

pub async fn frames_while_moving(
    harness: &mut Harness,
    target: Target,
    watcher: &mut Watcher,
    count: usize,
) -> Vec<VideoFrame> {
    let mut frames = vec![watcher.frame().await];
    let mut step = 0;
    while frames.len() < count {
        harness.act(target, Action::MouseMove(wiggle(step))).await;
        step += 1;
        frames.push(watcher.frame().await);
        frames.extend(watcher.drain_frames());
    }
    frames.truncate(count);
    frames
}

fn wiggle(step: usize) -> Point {
    let offset = u16::try_from(step % 50).unwrap() * 10;
    Point {
        x: 100 + offset,
        y: 100 + offset / 2,
    }
}

async fn spawn_agent_move(
    harness: &Harness,
    point: Point,
) -> tokio::task::JoinHandle<DisplayResponse> {
    let mut client = harness.another_client().await;
    tokio::spawn(async move {
        client
            .request::<Display>(DisplayRequest::Act {
                target: agent(1),
                action: Action::MouseMove(point),
            })
            .await
            .unwrap()
    })
}

async fn control(client: &mut Client, watch: WatchId, take: bool) -> DisplayResponse {
    client
        .request::<Display>(DisplayRequest::Control { watch, take })
        .await
        .unwrap()
}

async fn input(client: &mut Client, watch: WatchId, input: OwnerInput) -> DisplayResponse {
    client
        .request::<Display>(DisplayRequest::Input { watch, input })
        .await
        .unwrap()
}

async fn inputs(client: &mut Client, watch: WatchId, inputs: Vec<OwnerInput>) -> DisplayResponse {
    client
        .request::<Display>(DisplayRequest::Inputs { watch, inputs })
        .await
        .unwrap()
}

async fn act(client: &mut Client, target: Target, action: Action) {
    let response = client
        .request::<Display>(DisplayRequest::Act { target, action })
        .await
        .unwrap();
    assert_eq!(response, DisplayResponse::Acted(ActionOutput::Done));
}

async fn is_open(harness: &mut Harness, target: Target) -> bool {
    harness
        .displays()
        .await
        .iter()
        .any(|display| display.target == target)
}

fn tally(frames: &[VideoFrame]) -> String {
    let window = COST_WINDOW.as_secs_f64();
    let bytes: usize = frames.iter().map(|frame| frame.data.len()).sum();
    let keys = frames.iter().filter(|frame| frame.key).count();
    let largest_key = frames
        .iter()
        .filter(|frame| frame.key)
        .map(|frame| frame.data.len())
        .max()
        .unwrap_or(0);
    format!(
        "{:.1} frames/s, {keys} key frames (largest {} KiB), {:.0} kbit/s",
        f64::from(u32::try_from(frames.len()).unwrap()) / window,
        largest_key / 1024,
        f64::from(u32::try_from(bytes).unwrap()) * 8.0 / 1000.0 / window
    )
}

async fn cpu_percent(pid: u32, during: impl Future<Output = ()>) -> f64 {
    let before = cpu_ticks(pid);
    let started = Instant::now();
    during.await;
    let ticks = cpu_ticks(pid) - before;
    f64::from(u32::try_from(ticks).unwrap()) / USER_HZ / started.elapsed().as_secs_f64() * 100.0
}

fn cpu_ticks(pid: u32) -> u64 {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
    let (_, after_command) = stat.rsplit_once(')').unwrap();
    let fields: Vec<&str> = after_command.split_whitespace().collect();
    fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap()
}
