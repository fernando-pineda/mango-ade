use std::time::Duration;

use mango_display::family::{
    Action, ActionOutput, Click, DisplayError, DisplayResponse, Point, ScrollDirection,
};

use mango_display::family::{Display, DisplayEvent, DisplayRequest, TabId, Target};
use mango_protocol::bots::BotId;

use crate::support::{
    Harness, IDLE_NEVER, TestPage, agent, bot, cgroup_of, chrome_has_focus, chrome_windows,
    page_targets, pids_in, processes_naming, wait_until,
};

pub const FIELD: Point = Point { x: 640, y: 100 };
pub const BODY: Point = Point { x: 640, y: 600 };
const READY: Point = Point { x: 1000, y: 700 };
const READY_ATTEMPTS: usize = 30;
const READY_WAIT: Duration = Duration::from_secs(1);
const REOPEN_GUARD: Duration = Duration::from_secs(5);

pub fn click(at: Point) -> Click {
    Click {
        at: Some(at),
        modifiers: None,
    }
}

fn key(combo: &str) -> Action {
    Action::Key {
        combo: combo.to_owned(),
        repeat: 1,
    }
}

pub async fn open_page(harness: &mut Harness, page: &mut TestPage) {
    assert_eq!(
        harness.open(agent(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;
    wait_for_input(harness, page).await;
}

async fn wait_for_input(harness: &mut Harness, page: &mut TestPage) {
    for _ in 0..READY_ATTEMPTS {
        harness.act(agent(1), Action::LeftClick(click(READY))).await;
        if page.arrives("click", "1000,700", READY_WAIT).await {
            return;
        }
    }
    panic!("the page never received a click");
}

#[tokio::test]
async fn mouse_actions_reach_the_page() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;

    harness.act(agent(1), Action::LeftClick(click(BODY))).await;
    page.expect("click", "640,600").await;
    harness
        .act(agent(1), Action::DoubleClick(click(BODY)))
        .await;
    page.expect("dblclick", "640,600").await;
    harness
        .act(
            agent(1),
            Action::LeftClickDrag {
                start: Point { x: 300, y: 400 },
                end: Point { x: 500, y: 450 },
                modifiers: None,
            },
        )
        .await;
    page.expect("mousedown", "300,400").await;
    page.expect("mouseup", "500,450").await;
    harness
        .act(
            agent(1),
            Action::Scroll {
                direction: ScrollDirection::Down,
                amount: 5,
                at: Some(BODY),
                modifiers: None,
            },
        )
        .await;
    let scrolled = page.next_value("scroll").await;
    let (_, y) = scrolled.split_once(',').unwrap();
    assert!(
        y.parse::<f64>().unwrap() > 0.0,
        "scroll position {scrolled}"
    );
}

#[tokio::test]
async fn typing_after_restart_rebinds_keycodes_of_the_earlier_run() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    harness.act(agent(1), Action::LeftClick(click(FIELD))).await;
    page.expect("click", "640,100").await;
    let more_than_free_keycodes = "αβγδεζηθικλμνξοπρστυφχψω";
    harness
        .act(agent(1), Action::Type(more_than_free_keycodes.to_owned()))
        .await;
    page.expect("input", more_than_free_keycodes).await;

    harness.restart(IDLE_NEVER).await;

    harness.act(agent(1), Action::Type("ж".to_owned())).await;
    page.expect("input", &format!("{more_than_free_keycodes}ж"))
        .await;
}

#[tokio::test]
async fn keyboard_actions_reach_the_page() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    harness.act(agent(1), Action::LeftClick(click(FIELD))).await;
    page.expect("click", "640,100").await;

    harness
        .act(agent(1), Action::Type("hello mango".to_owned()))
        .await;
    page.expect("input", "hello mango").await;
    harness.act(agent(1), Action::Type("é".to_owned())).await;
    page.expect("input", "hello mangoé").await;
    harness.act(agent(1), key("ctrl+a")).await;
    harness.act(agent(1), key("BackSpace")).await;
    page.expect("input", "").await;

    for (combo, dom_key) in [
        ("Return", "Enter"),
        ("Page_Down", "PageDown"),
        ("Prior", "PageUp"),
        ("KP_Enter", "Enter"),
    ] {
        harness.act(agent(1), key(combo)).await;
        page.expect("keydown", dom_key).await;
    }
    assert_eq!(
        harness.act(agent(1), key("XF86AudioMute")).await,
        ActionOutput::Done
    );

    harness.act(agent(1), key("ctrl+é+ü")).await;
    page.expect("keydown", "Control").await;
    harness.act(agent(1), Action::Type("ok".to_owned())).await;
    page.expect("input", "ok").await;
}

#[tokio::test]
async fn named_profile_is_held_and_keeps_cookies() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    let set_url = format!("{}?set=1", page.url);
    assert_eq!(
        harness.open(agent(1), &set_url, Some("work")).await,
        DisplayResponse::Opened
    );
    page.expect("cookie-set", "mango=kept").await;
    assert_eq!(harness.display(agent(1)).await.profiles, ["work"]);

    assert_eq!(
        harness.open(agent(2), &page.url, Some("work")).await,
        DisplayResponse::Error(DisplayError::ProfileHeld {
            profile: "work".to_owned(),
            holder: agent(1),
        })
    );
    assert_eq!(
        harness.open(agent(2), &page.url, Some("../work")).await,
        DisplayResponse::Error(DisplayError::InvalidProfile("../work".to_owned()))
    );

    harness.close(agent(1)).await;
    assert_eq!(
        processes_naming(&harness.state.join("profiles/work")),
        Vec::<String>::new()
    );
    assert_eq!(
        harness.open(agent(2), &page.url, Some("work")).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "mango=kept").await;
}

#[tokio::test]
async fn bot_profile_persists_and_belongs_to_one_bot() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    let first_profile = harness.state.join("bots/1/browser-profile");
    let set_url = format!("{}?set=1", page.url);
    assert_eq!(
        harness.open(bot(1), &set_url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie-set", "mango=kept").await;
    assert!(!processes_naming(&first_profile).is_empty());

    assert_eq!(
        harness.open(bot(2), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;
    assert!(!processes_naming(&harness.state.join("bots/2/browser-profile")).is_empty());

    harness.close(bot(1)).await;
    harness.restart(IDLE_NEVER).await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "mango=kept").await;

    harness.service.delete_bot(BotId(1)).await.unwrap();
    assert_eq!(processes_naming(&first_profile), Vec::<String>::new());
    assert!(!harness.state.join("bots/1").exists());
    assert!(harness.state.join("bots/2/browser-profile").exists());
}

#[tokio::test]
async fn bot_browser_is_driven_in_place_over_a_fresh_debugging_port() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_driver_stack().await {
        return;
    }
    let profile = harness.state.join("bots/1/browser-profile");
    let active_port = profile.join("DevToolsActivePort");
    let stale = "1\n/devtools/browser/stale\n";
    std::fs::create_dir_all(&profile).unwrap();
    std::fs::write(&active_port, stale).unwrap();
    let mut page = TestPage::serve().await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("webdriver", "false").await;
    let active = std::fs::read_to_string(&active_port).unwrap();
    assert_ne!(active, stale);
    let port = active.lines().next().unwrap();

    assert_eq!(
        harness
            .open(bot(1), &format!("{}?set=1", page.url), None)
            .await,
        DisplayResponse::Opened
    );
    page.expect("cookie-set", "mango=kept").await;
    assert_eq!(page_targets(port).await, 1);
    let number = harness.display(bot(1)).await.number;
    assert_eq!(chrome_windows(&harness.state, bot(1), number), 1);

    let refused = harness.open(bot(1), "http://127.0.0.1:1/", None).await;
    assert!(
        matches!(&refused, DisplayResponse::Error(DisplayError::ChromeFailed(reason)) if reason.contains("net::ERR_UNSAFE_PORT")),
        "{refused:?}"
    );

    harness.restart(IDLE_NEVER).await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "mango=kept").await;
    assert_eq!(page_targets(port).await, 1);
}

#[tokio::test]
async fn browser_has_webgl_and_no_webdriver() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    assert_eq!(
        harness.open(bot(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("webdriver", "false").await;
    page.expect("webgl", "on").await;
}

#[tokio::test]
async fn browser_request_starts_one_chrome_and_reuses_it() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut other = harness.another_client().await;
    let browser = DisplayRequest::Browser {
        target: agent(1),
        tab: None,
    };

    let (first, second) = tokio::join!(
        harness.request(browser.clone()),
        other.request::<Display>(browser.clone())
    );

    assert_eq!(first, DisplayResponse::Opened);
    assert_eq!(second.unwrap(), DisplayResponse::Opened);
    let number = harness.display(agent(1)).await.number;
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 1);
    assert_eq!(
        harness.request(browser.clone()).await,
        DisplayResponse::Opened
    );
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 1);

    harness.close(agent(1)).await;
    assert_eq!(harness.request(browser).await, DisplayResponse::Opened);
    let reopened = harness.display(agent(1)).await.number;
    assert_eq!(chrome_windows(&harness.state, agent(1), reopened), 1);
}

#[tokio::test]
async fn agent_profile_named_owner_is_not_the_owner_profile() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let page = TestPage::serve().await;
    let owner_profile = harness.state.join("owner-profile");

    assert_eq!(
        harness.open(agent(1), &page.url, Some("owner")).await,
        DisplayResponse::Opened
    );
    assert_eq!(processes_naming(&owner_profile), Vec::<String>::new());
    assert!(!owner_profile.exists());

    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: Target::Owner,
                tab: None,
            })
            .await,
        DisplayResponse::Opened
    );
    assert!(!processes_naming(&owner_profile).is_empty());
    harness.close(Target::Owner).await;
}

#[tokio::test]
async fn e2e_recipe() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;

    harness.screenshot(agent(1)).await;
    open_page(&mut harness, &mut page).await;
    save_artifact(&mut harness, "e2e-opened.png").await;
    harness.act(agent(1), Action::LeftClick(click(FIELD))).await;
    page.expect("click", "640,100").await;
    harness
        .act(agent(1), Action::Type("e2e works".to_owned()))
        .await;
    page.expect("input", "e2e works").await;
    save_artifact(&mut harness, "e2e-typed.png").await;
    let slice = harness.display(agent(1)).await.slice;
    let cgroup = cgroup_of(&slice);
    assert!(
        pids_in(&cgroup).len() >= 2,
        "Xvfb and Chrome run in {slice}"
    );

    harness.close(agent(1)).await;

    assert!(pids_in(&cgroup).is_empty());
    assert!(!cgroup.exists());
    assert_eq!(processes_naming(&harness.state), Vec::<String>::new());
    assert!(harness.displays().await.is_empty());
}

#[tokio::test]
async fn chrome_that_exits_is_started_again() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let browser = DisplayRequest::Browser {
        target: agent(1),
        tab: None,
    };
    assert_eq!(harness.request(browser).await, DisplayResponse::Opened);
    let number = harness.display(agent(1)).await.number;
    assert!(chrome_has_focus(&harness.state, agent(1), number));

    harness.act(agent(1), key("ctrl+shift+w")).await;

    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 0).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 1).await;
}

#[tokio::test]
async fn chrome_closed_again_right_after_its_restart_comes_back_on_request() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let browser = DisplayRequest::Browser {
        target: agent(1),
        tab: None,
    };
    assert_eq!(
        harness.request(browser.clone()).await,
        DisplayResponse::Opened
    );
    let number = harness.display(agent(1)).await.number;
    assert!(chrome_has_focus(&harness.state, agent(1), number));
    harness.act(agent(1), key("ctrl+shift+w")).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 0).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 1).await;
    let restarted = tokio::time::Instant::now();

    wait_until(|| chrome_has_focus(&harness.state, agent(1), number)).await;
    harness.act(agent(1), key("ctrl+shift+w")).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 0).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 0);

    assert_eq!(harness.request(browser).await, DisplayResponse::Opened);
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 1);
    assert!(chrome_has_focus(&harness.state, agent(1), number));
    tokio::time::sleep_until(restarted + REOPEN_GUARD).await;
    harness.act(agent(1), key("ctrl+shift+w")).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 0).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 1).await;
}

#[tokio::test]
async fn open_url_right_after_chrome_exited_shows_the_page() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve().await;
    open_page(&mut harness, &mut page).await;
    let number = harness.display(agent(1)).await.number;

    harness.act(agent(1), key("ctrl+shift+w")).await;
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 0).await;

    assert_eq!(
        harness.open(agent(1), &page.url, None).await,
        DisplayResponse::Opened
    );
    page.expect("cookie", "").await;
}

#[tokio::test]
async fn multiple_browser_tabs_open_separate_windows_and_report_titles() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut watcher = if harness.has_video_stack().await {
        Some(harness.watch_tab(agent(1), Some(TabId(1))).await)
    } else {
        None
    };
    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: Some(TabId(1)),
            })
            .await,
        DisplayResponse::Opened
    );
    let number = harness.display(agent(1)).await.number;
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 1);

    assert_eq!(
        harness
            .request(DisplayRequest::Navigate {
                target: agent(1),
                tab: Some(TabId(1)),
                url: "data:text/html,<title>VPS Alpha</title><body>alpha</body>".to_owned(),
            })
            .await,
        DisplayResponse::Opened
    );
    if let Some(watcher) = &mut watcher {
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if let DisplayEvent::Page(page) = watcher.next().await
                    && page.title == "VPS Alpha"
                {
                    return;
                }
            }
        })
        .await
        .expect("did not receive VPS Alpha page title");
    }

    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: Some(TabId(2)),
            })
            .await,
        DisplayResponse::Opened
    );
    assert_eq!(chrome_windows(&harness.state, agent(1), number), 2);

    assert_eq!(
        harness
            .request(DisplayRequest::CloseTab {
                target: agent(1),
                tab: TabId(2),
            })
            .await,
        DisplayResponse::Closed
    );
    wait_until(|| chrome_windows(&harness.state, agent(1), number) == 1).await;
}

#[tokio::test]
async fn open_url_notifies_browser_opened_only_for_agent_open_url() {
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
    assert_eq!(
        harness
            .request(DisplayRequest::Navigate {
                target: agent(1),
                tab: None,
                url: "data:text/html,<title>Nav</title>".to_owned(),
            })
            .await,
        DisplayResponse::Opened
    );
    assert!(harness.browser_opened().is_empty());

    assert_eq!(
        harness
            .open(
                Target::Bot(mango_protocol::bots::BotId(7)),
                "data:text/html,<title>Bot</title>",
                None
            )
            .await,
        DisplayResponse::Opened
    );
    assert!(harness.browser_opened().is_empty());

    assert_eq!(
        harness
            .open(agent(1), "data:text/html,<title>Agent</title>", None)
            .await,
        DisplayResponse::Opened
    );
    assert_eq!(
        harness.browser_opened(),
        vec![mango_protocol::session::SessionId(1)]
    );
}

async fn save_artifact(harness: &mut Harness, name: &str) {
    let Some(dir) = std::env::var_os("MANGO_E2E_ARTIFACTS") else {
        return;
    };
    if let ActionOutput::Screenshot(shot) = harness.act(agent(1), Action::Screenshot).await {
        std::fs::write(std::path::Path::new(&dir).join(name), &shot.png).unwrap();
    }
}
