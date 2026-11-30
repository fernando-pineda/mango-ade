use std::time::Duration;

use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::TermMode;
use alacritty_terminal::vte::ansi::{Color, NamedColor};
use mango_client::Events;
use mango_protocol::session::{Session, SessionEvent, SessionId, SessionRequest, SessionResponse};

use crate::support::{
    Host, Rendered, attach, contains, next_event, output_until, snapshot_containing,
};

#[tokio::test]
async fn attach_returns_the_screen_then_live_output() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "agent",
            "printf 'first line\\nsecond line\\n'; exec cat",
        )
        .await;
    let snapshot = snapshot_containing(&host, info.id, 80, 24, b"second line").await;
    assert_eq!((snapshot.cols, snapshot.rows), (80, 24));
    let rendered = Rendered::new(&snapshot);
    assert_eq!(rendered.row(0), "first line");
    assert_eq!(rendered.row(1), "second line");

    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, info.id, 80, 24).await;
    host.input(info.id, b"typed\n").await;
    output_until(&mut events, b"typed\r\ntyped\r\n").await;
}

#[tokio::test]
async fn snapshot_reproduces_an_alternate_screen_program_and_the_screen_below_it() {
    let mut host = Host::start().await;
    let script = "printf 'shell history\\n'; printf '\\033[?1049h\\033[2J\\033[3;5H\\033[1;31mfull screen app\\033[0m'; exec cat";
    let info = host.create(None, "vim-like", script).await;
    let snapshot = snapshot_containing(&host, info.id, 80, 24, b"full screen app").await;

    let mut rendered = Rendered::new(&snapshot);
    assert!(rendered.term().mode().contains(TermMode::ALT_SCREEN));
    assert_eq!(rendered.row(2), "    full screen app");
    let cell = &rendered.term().grid()[alacritty_terminal::index::Line(2)]
        [alacritty_terminal::index::Column(4)];
    assert!(
        cell.flags
            .contains(alacritty_terminal::term::cell::Flags::BOLD)
    );

    rendered.feed(b"\x1b[?1049l");
    assert!(!rendered.term().mode().contains(TermMode::ALT_SCREEN));
    assert_eq!(rendered.row(0), "shell history");
}

#[tokio::test]
async fn two_clients_attached_to_one_session_both_get_the_output() {
    let mut host = Host::start().await;
    let info = host.create(None, "shared", "exec cat").await;
    let mut first = host.client().await;
    let mut second = host.client().await;
    let (_, mut first_events) = attach(&mut first, info.id, 80, 24).await;
    let (_, mut second_events) = attach(&mut second, info.id, 80, 24).await;
    host.input(info.id, b"hello both\n").await;
    output_until(&mut first_events, b"hello both").await;
    output_until(&mut second_events, b"hello both").await;
}

#[tokio::test]
async fn resize_reaches_the_program() {
    let mut host = Host::start().await;
    let info = host.create(None, "shell", "exec sh").await;
    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, info.id, 100, 30).await;
    host.input(info.id, b"stty size\n").await;
    output_until(&mut events, b"30 100").await;

    let mut other = host.client().await;
    let response = other
        .request::<Session>(SessionRequest::Resize {
            session: info.id,
            cols: 90,
            rows: 20,
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);
    host.input(info.id, b"stty size\n").await;
    output_until(&mut events, b"20 90").await;
}

#[tokio::test]
async fn read_returns_the_last_lines_as_text() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "printer",
            "for i in 1 2 3 4 5 6 7 8; do echo row$i; done; exec cat",
        )
        .await;
    let mut client = host.client().await;
    let (snapshot, mut events) = attach(&mut client, info.id, 80, 24).await;
    let mut seen = snapshot.screen;
    while !contains(&seen, b"row8") {
        match next_event(&mut events).await {
            SessionEvent::Output { bytes, .. } => seen.extend_from_slice(&bytes),
            other => panic!("unexpected event {other:?}"),
        }
    }
    let mut reader = host.client().await;
    let response = reader
        .request::<Session>(SessionRequest::Read {
            session: info.id,
            last: 3,
        })
        .await
        .unwrap();
    assert_eq!(
        response,
        SessionResponse::Text("row6\nrow7\nrow8".to_owned())
    );
}

#[tokio::test]
async fn snapshot_keeps_a_pending_wrap_at_the_end_of_a_full_line() {
    let mut host = Host::start().await;
    let info = host.create(None, "wrap", "exec cat").await;
    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, info.id, 20, 5).await;
    host.input(info.id, b"01234567890123456789").await;
    output_until(&mut events, b"01234567890123456789").await;

    let mut other = host.client().await;
    let (snapshot, _) = attach(&mut other, info.id, 20, 5).await;
    let mut rendered = Rendered::new(&snapshot);
    rendered.feed(b"X");
    assert_eq!(rendered.row(0), "01234567890123456789");
    assert_eq!(rendered.row(1), "X");
}

#[tokio::test]
async fn a_large_paste_goes_through_without_stalling() {
    let mut host = Host::start().await;
    let info = host
        .create(None, "paste", "stty raw -echo; echo ready; exec cat")
        .await;
    let mut client = host.client().await;
    let (snapshot, mut events) = attach(&mut client, info.id, 80, 24).await;
    if !contains(&snapshot.screen, b"ready") {
        output_until(&mut events, b"ready").await;
    }
    let paste: Vec<u8> = (0..(1 << 20)).map(|i: u32| b'a' + (i % 26) as u8).collect();
    let sender = {
        let socket = host.socket.clone();
        let paste = paste.clone();
        let session = info.id;
        tokio::spawn(async move {
            let mut client = mango_client::Client::connect_unix(&socket).await.unwrap();
            for chunk in paste.chunks(64 * 1024) {
                let response = client
                    .request::<Session>(SessionRequest::Input {
                        session,
                        bytes: chunk.to_vec(),
                    })
                    .await
                    .unwrap();
                assert_eq!(response, SessionResponse::Accepted);
            }
        })
    };
    let mut echoed = Vec::new();
    while echoed.len() < paste.len() {
        match next_event(&mut events).await {
            SessionEvent::Output { bytes, .. } => echoed.extend_from_slice(&bytes),
            other => panic!("unexpected event {other:?}"),
        }
    }
    sender.await.unwrap();
    assert_eq!(echoed, paste);
}

#[tokio::test]
async fn a_client_that_falls_behind_is_detached_and_can_attach_again() {
    const FIRST_BEHIND: u64 = 16 * 1024 * 1024;
    const LAST_BEHIND: u64 = 256 * 1024 * 1024;
    let mut host = Host::start().await;
    let info = host.create(None, "flood", "exec yes flood").await;
    let mut slow = host.client().await;
    {
        let (snapshot, mut events) = attach(&mut slow, info.id, 80, 24).await;
        let mut received = snapshot.offset;
        let mut behind = FIRST_BEHIND;
        loop {
            assert!(
                behind <= LAST_BEHIND,
                "not detached at {LAST_BEHIND} bytes behind"
            );
            let target = host.wait_scrollback_total(info.id, received + behind).await;
            if detached_before(&mut events, info.id, &mut received, target).await {
                break;
            }
            behind *= 2;
        }
    }
    let (snapshot, _) = attach(&mut slow, info.id, 80, 24).await;
    assert_eq!(Rendered::new(&snapshot).row(0), "flood");
}

async fn detached_before(
    events: &mut Events<'_, Session>,
    session: SessionId,
    received: &mut u64,
    target: u64,
) -> bool {
    while *received < target {
        match next_event(events).await {
            SessionEvent::Output { bytes, .. } => *received += bytes.len() as u64,
            SessionEvent::Detached { session: detached } => {
                assert_eq!(detached, session);
                return true;
            }
            other => panic!("unexpected event {other:?}"),
        }
    }
    false
}

#[tokio::test]
async fn attaching_in_the_middle_of_an_escape_sequence_keeps_the_screen_right() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "split",
            "printf '\\033[3'; sleep 2; printf '1mred'; exec cat",
        )
        .await;
    host.wait_scrollback(info.id, |log| log.ends_with(b"\x1b[3"))
        .await;
    let mut client = host.client().await;
    let (snapshot, mut events) = attach(&mut client, info.id, 80, 24).await;
    let mut rendered = Rendered::new(&snapshot);
    rendered.feed(&output_until(&mut events, b"red").await);
    assert_eq!(rendered.row(0), "red");
    let cell = &rendered.term().grid()[Line(0)][Column(0)];
    assert_eq!(cell.fg, Color::Named(NamedColor::Red));
}

#[tokio::test]
async fn a_line_feed_inside_an_unfinished_sequence_is_not_applied_twice() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "split",
            "printf 'one\\033[3\\n'; sleep 2; printf '1mred'; exec cat",
        )
        .await;
    host.wait_scrollback(info.id, |log| log.ends_with(b"\x1b[3\r\n"))
        .await;
    let mut client = host.client().await;
    let (snapshot, mut events) = attach(&mut client, info.id, 80, 24).await;
    let mut rendered = Rendered::new(&snapshot);
    rendered.feed(&output_until(&mut events, b"red").await);
    assert_eq!(
        (rendered.row(0), rendered.row(1)),
        ("one".to_owned(), "red".to_owned())
    );
    let cell = &rendered.term().grid()[Line(1)][Column(0)];
    assert_eq!(cell.fg, Color::Named(NamedColor::Red));
}

#[tokio::test]
async fn read_shows_output_of_a_synchronized_update_that_never_ends() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "sync",
            "printf '\\033[?2026h'; echo hello; exec sleep 600",
        )
        .await;
    host.wait_scrollback(info.id, |log| log.ends_with(b"hello\r\n"))
        .await;
    let mut reader = host.client().await;
    let response = reader
        .request::<Session>(SessionRequest::Read {
            session: info.id,
            last: 1,
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Text("hello".to_owned()));
}

#[tokio::test]
async fn attaching_in_the_middle_of_a_synchronized_update_keeps_the_whole_frame() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "sync",
            "printf '\\033[?2026hAAA'; sleep 2; printf 'BBB\\033[?2026l'; exec cat",
        )
        .await;
    host.wait_scrollback(info.id, |log| log.ends_with(b"AAA"))
        .await;
    let mut client = host.client().await;
    let (snapshot, mut events) = attach(&mut client, info.id, 80, 24).await;
    let mut rendered = Rendered::new(&snapshot);
    rendered.feed(&output_until(&mut events, b"\x1b[?2026l").await);
    assert_eq!(rendered.row(0), "AAABBB");
}

#[tokio::test]
async fn read_and_attach_still_answer_when_the_program_does_not_read_its_input() {
    let mut host = Host::start().await;
    let info = host
        .create(None, "deaf", "stty raw -echo; echo deaf; exec sleep 600")
        .await;
    snapshot_containing(&host, info.id, 80, 24, b"deaf").await;
    let chunk = vec![b'x'; 64 * 1024];
    for _ in 0..80 {
        host.input(info.id, &chunk).await;
    }
    let mut reader = host.client().await;
    let response = tokio::time::timeout(
        Duration::from_secs(5),
        reader.request::<Session>(SessionRequest::Read {
            session: info.id,
            last: 1,
        }),
    )
    .await
    .expect("read did not answer")
    .unwrap();
    assert_eq!(response, SessionResponse::Text("deaf".to_owned()));
    let snapshot = tokio::time::timeout(
        Duration::from_secs(5),
        snapshot_containing(&host, info.id, 80, 24, b"deaf"),
    )
    .await
    .expect("attach did not answer");
    assert_eq!(Rendered::new(&snapshot).row(0), "deaf");
}
