mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS,
    DEFAULT_TURN_IDLE_TIMEOUT,
};
use mango_client::Client;
use mango_protocol::bots::{
    Action, BotEvent, BotId, BotSettings, Bots, BotsRequest, BotsResponse, BrowserStep,
    ChatMessage, ComponentProp, CustomComponentSpec, Feedback, FlowCommand, GenerationStatus,
    ImageFormat, ImageGeneration, MediaKind, MediaSource, Outcome, PageRequest, Part, PropKind,
    Role, UiChartKind, UiComponent, UiDesignOption, UiMedia, UiNumber, UiOption, UiOptionPreview,
    UiPlace, UiQuestion, UiSelect, UiSeries,
};
use serde_json::{Value, json};
use support::{Daemon, FakeAgent, FakeHost};

async fn start(label: &str, compact_after: Duration) -> (PathBuf, Daemon, FakeHost) {
    let dir = std::env::temp_dir().join(format!("mango-bots-chat-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .unwrap();
    let socket = dir.join("mango.sock");
    let agent = FakeAgent::install(&dir);
    let host = FakeHost::new("local");
    let bots = BotsService::open(
        BotsConfig {
            state_dir: dir.join("bots"),
            providers_file: agent.providers_file(),
            mango_program: agent.mango_program(),
            daemon_socket: socket.clone(),
            task_poll_interval: Some(Duration::from_secs(3600)),
            compact_after,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            side_reply_timeout: Duration::ZERO,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        host.clone(),
    )
    .unwrap();
    let daemon = Daemon::start(socket, None, bots, agent).await;
    (dir, daemon, host)
}

async fn turn(daemon: &Daemon, bot: BotId, text: &str) {
    if let Some(error) = attempt(daemon, bot, text).await {
        panic!("the turn failed: {error}");
    }
}

async fn attempt(daemon: &Daemon, bot: BotId, text: &str) -> Option<String> {
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: text.to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    while let Some(event) = events.next().await {
        match event.unwrap() {
            BotEvent::Finished => return None,
            BotEvent::Failed(error) => return Some(error),
            _ => {}
        }
    }
    panic!("the turn never finished");
}

async fn history(daemon: &Daemon, bot: BotId) -> Vec<ChatMessage> {
    match daemon.request(BotsRequest::History(bot)).await {
        BotsResponse::History { messages, .. } => messages,
        other => panic!("expected History, got {other:?}"),
    }
}

fn image(source: MediaSource) -> Action {
    Action::RenderUi(UiComponent::Image {
        media: UiMedia {
            kind: MediaKind::Image,
            source,
            alt: "after".to_owned(),
            title: Some("Settings page".to_owned()),
            caption: None,
        },
    })
}

#[tokio::test]
async fn browser_tools_answer_with_page_state_and_refuse_private_addresses() {
    let (dir, daemon, _host) = start("browser", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Surfer").await;

    let opened = daemon
        .act(bot, Action::Browse("https://93.184.215.14".to_owned()))
        .await;
    assert_eq!(
        said(&opened),
        "opened\npage: Example | https://example.com/ diff=false"
    );
    let changes = daemon
        .act(bot, Action::BrowserSnapshot { diff: true })
        .await;
    assert_eq!(
        said(&changes),
        "page: Example | https://example.com/ diff=true"
    );
    let refused = daemon
        .act(
            bot,
            Action::BrowserAct(vec![BrowserStep::Navigate {
                url: "http://127.0.0.1:8080/".to_owned(),
            }]),
        )
        .await;
    assert!(
        matches!(&refused, Outcome::Failed(reason) if reason.contains("cannot be opened")),
        "{refused:?}"
    );
    let acted = daemon
        .act(
            bot,
            Action::BrowserAct(vec![BrowserStep::TabNew {
                url: Some("https://93.184.215.14".to_owned()),
            }]),
        )
        .await;
    assert_eq!(
        said(&acted),
        r#"done: [TabNew { url: Some("https://93.184.215.14/") }]"#
    );
    let fetch = |url: &str| {
        Action::BrowserFetch(PageRequest {
            method: "GET".to_owned(),
            url: url.to_owned(),
            headers: Vec::new(),
            body: None,
            timeout_ms: None,
        })
    };
    for private in [
        "http://127.0.0.1:8080/api",
        "http://169.254.169.254/latest/meta-data",
        "http://[::1]/",
        "file:///etc/passwd",
    ] {
        let refused = daemon.act(bot, fetch(private)).await;
        assert!(
            matches!(&refused, Outcome::Failed(reason) if reason.contains("cannot be opened") || reason.contains("only http and https")),
            "{private}: {refused:?}"
        );
    }
    assert_eq!(
        said(&daemon.act(bot, fetch("https://93.184.215.14/api/me")).await),
        "fetched GET https://93.184.215.14/api/me"
    );
    let saved = daemon
        .act(
            bot,
            Action::BrowserFlow(FlowCommand::Save {
                name: "local".to_owned(),
                steps: vec![BrowserStep::Navigate {
                    url: "http://192.168.1.1/".to_owned(),
                }],
                params: Default::default(),
            }),
        )
        .await;
    assert!(
        matches!(&saved, Outcome::Failed(reason) if reason.contains("cannot be opened")),
        "{saved:?}"
    );
    assert_eq!(
        said(
            &daemon
                .act(bot, Action::BrowserFlow(FlowCommand::List))
                .await
        ),
        "flow: List"
    );
    let picture = daemon.act(bot, Action::Capture(ImageFormat::Jpeg)).await;
    assert_eq!(
        picture,
        Outcome::Picture {
            format: ImageFormat::Jpeg,
            data: b"image/jpeg".to_vec(),
        }
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn idle_auto_compaction_posts_a_notice_and_the_fresh_session_re_reads_memory() {
    let (dir, daemon, host) = start("compact", Duration::from_millis(400)).await;
    let bot = daemon.create_bot("Keeper").await;
    let worker = match daemon
        .request(BotsRequest::CreateWorker {
            bot,
            name: "builder".to_owned(),
            cwd: None,
            command: vec!["cat".to_owned()],
        })
        .await
    {
        BotsResponse::Worker(info) => info.id,
        other => panic!("expected Worker, got {other:?}"),
    };
    let remembered = daemon
        .act(
            bot,
            Action::Remember("deploys go through staging".to_owned()),
        )
        .await;
    assert_eq!(remembered, Outcome::Text("remembered as 1".to_owned()));
    let mut watcher = Client::connect_unix(&daemon.socket).await.unwrap();
    let (accepted, mut reports) = watcher
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);
    turn(&daemon, bot, "one").await;
    let notice = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let BotEvent::Report { bot: from, message } = reports.next().await.unwrap().unwrap()
                && message.role == Role::Compaction
            {
                return (from, message);
            }
        }
    })
    .await
    .expect("no compaction notice");
    assert_eq!(notice.0, bot);
    let Part::Text(summary) = &notice.1.parts[0] else {
        panic!("expected a text summary, got {:?}", notice.1.parts);
    };
    assert!(
        summary.starts_with("Compacted 4 messages after inactivity"),
        "{summary}"
    );
    let visible = history(&daemon, bot).await;
    assert_eq!(visible.len(), 5, "{visible:?}");
    assert_eq!(visible.last(), Some(&notice.1));

    let before = daemon.agent.prompts();
    assert!(
        before
            .iter()
            .all(|prompt| !prompt.contains("<mango-wake-up>"))
    );
    turn(&daemon, bot, "two").await;
    let woke = daemon.agent.prompts().last().unwrap().clone();
    for expected in [
        "<mango-wake-up>",
        "knowledge_for",
        "knowledge_search",
        "1. deploys go through staging",
        "\"name\":\"builder\"",
        "Previous conversation summary: Compacted 4 messages",
    ] {
        assert!(woke.contains(expected), "{expected}: {woke}");
    }
    assert!(woke.trim_end().ends_with("two"), "{woke}");
    assert!(host.created().iter().any(|(owner, _)| *owner == bot));
    assert!(
        host.agents_now()
            .iter()
            .any(|owned| owned.info.id == worker && owned.owner_bot == Some(bot))
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_failed_turn_after_compaction_keeps_the_wake_up_for_the_next_session() {
    let (dir, daemon, _host) = start("woke-failed", Duration::from_millis(400)).await;
    let bot = daemon.create_bot("Keeper").await;
    turn(&daemon, bot, "one").await;
    turn(&daemon, bot, "two").await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while history(&daemon, bot)
        .await
        .last()
        .map(|message| &message.role)
        != Some(&Role::Compaction)
    {
        assert!(tokio::time::Instant::now() < deadline, "never compacted");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let failed = attempt(&daemon, bot, "fail").await;
    assert!(
        failed
            .as_deref()
            .is_some_and(|error| error.contains("task exploded")),
        "{failed:?}"
    );
    assert_eq!(history(&daemon, bot).await.last().unwrap().role, Role::Bot);
    turn(&daemon, bot, "three").await;
    let prompts = daemon.agent.prompts();
    let woke: Vec<&String> = prompts
        .iter()
        .filter(|prompt| prompt.contains("<mango-wake-up>"))
        .collect();
    assert_eq!(woke.len(), 2, "{prompts:#?}");
    assert!(woke[1].trim_end().ends_with("three"), "{prompts:#?}");

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn zero_idle_minutes_never_compacts() {
    let (dir, daemon, _host) = start("never", Duration::ZERO).await;
    let bot = daemon.create_bot("Keeper").await;
    turn(&daemon, bot, "one").await;
    turn(&daemon, bot, "two").await;
    let roles: Vec<Role> = history(&daemon, bot)
        .await
        .into_iter()
        .map(|message| message.role)
        .collect();
    assert_eq!(roles, [Role::User, Role::Bot, Role::User, Role::Bot]);
    assert!(
        daemon
            .agent
            .prompts()
            .iter()
            .all(|prompt| !prompt.contains("<mango-wake-up>"))
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

fn place(photo: Option<MediaSource>, lat: f64) -> UiPlace {
    UiPlace {
        name: "Cafe".to_owned(),
        lat: UiNumber(lat),
        lng: UiNumber(10.7),
        address: None,
        category: None,
        rating: Some(UiNumber(4.5)),
        description: None,
        url: None,
        photo,
    }
}

#[tokio::test]
async fn render_ui_copies_place_photos_and_validates_generative_ui_cards() {
    let (dir, daemon, _host) = start("genui", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Guide").await;
    let photo = dir.join("cafe.jpg");
    std::fs::write(&photo, b"jpeg").unwrap();
    let shown = daemon
        .act(
            bot,
            Action::RenderUi(UiComponent::PlacesMap {
                title: Some("Coffee".to_owned()),
                places: vec![place(
                    Some(MediaSource::Path(photo.display().to_string())),
                    59.9,
                )],
            }),
        )
        .await;
    assert_eq!(
        shown,
        Outcome::Text("shown to the owner in the chat".to_owned())
    );
    let reply = history(&daemon, bot).await.pop().unwrap();
    let Some(UiComponent::PlacesMap { places, .. }) =
        reply.parts.iter().find_map(|part| match part {
            Part::Ui(component) => Some(component),
            _ => None,
        })
    else {
        panic!("expected a places map, got {reply:?}");
    };
    assert!(
        matches!(&places[0].photo, Some(MediaSource::Attachment { mime_type, size: 4, .. }) if mime_type == "image/jpeg"),
        "{places:?}"
    );

    let chart = |chart, values: Vec<f64>| {
        Action::RenderUi(UiComponent::Chart {
            chart,
            title: None,
            labels: vec!["a".to_owned(), "b".to_owned()],
            series: vec![UiSeries {
                label: "s".to_owned(),
                values: values.into_iter().map(UiNumber).collect(),
            }],
        })
    };
    for (action, reason) in [
        (
            Action::RenderUi(UiComponent::PlacesMap {
                title: None,
                places: vec![place(None, 120.0)],
            }),
            "lat is -90 to 90",
        ),
        (chart(UiChartKind::Area, vec![1.0]), "one value per label"),
        (
            Action::RenderUi(UiComponent::Questionnaire {
                title: None,
                questions: vec![UiQuestion {
                    id: "q1".to_owned(),
                    question: "Which?".to_owned(),
                    select: UiSelect::Single,
                    options: vec![
                        UiOption {
                            value: "a".to_owned(),
                            label: "A".to_owned(),
                            description: None,
                        },
                        UiOption {
                            value: "a".to_owned(),
                            label: "B".to_owned(),
                            description: None,
                        },
                    ],
                    other: false,
                }],
            }),
            "unique values",
        ),
        (chart(UiChartKind::Bar, vec![1.0, f64::NAN]), "finite"),
        (
            Action::RenderUi(UiComponent::Progress {
                title: None,
                steps: vec!["one".to_owned()],
                completed: 2,
            }),
            "cannot exceed",
        ),
    ] {
        let refused = daemon.act(bot, action).await;
        assert!(
            matches!(&refused, Outcome::Failed(text) if text.contains(reason)),
            "{reason}: {refused:?}"
        );
    }

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

fn html_option(id: &str, html: &str, height: Option<u32>) -> UiDesignOption {
    UiDesignOption {
        id: id.to_owned(),
        title: format!("Option {id}"),
        description: None,
        preview: UiOptionPreview::Html {
            html: html.to_owned(),
            height,
        },
    }
}

fn design_options(options: Vec<UiDesignOption>) -> Action {
    Action::RenderUi(UiComponent::UiOptions {
        title: Some("Sidebar".to_owned()),
        prompt: None,
        options,
    })
}

#[tokio::test]
async fn render_ui_stages_design_option_images_and_refuses_unsafe_or_too_few_options() {
    let (dir, daemon, _host) = start("ui-options", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Designer").await;
    let mockup = dir.join("option-b.png");
    std::fs::write(&mockup, b"\x89PNG fake").unwrap();
    let card = |html: &str| html_option("a", html, Some(240));
    let shown = daemon
        .act(
            bot,
            design_options(vec![
                card(r#"<div class="flex gap-2 rounded-xl bg-mango-surface p-4">A</div>"#),
                UiDesignOption {
                    id: " b ".to_owned(),
                    title: "Photo".to_owned(),
                    description: Some("Moodboard".to_owned()),
                    preview: UiOptionPreview::Image {
                        media: UiMedia {
                            kind: MediaKind::Image,
                            source: MediaSource::Path(mockup.display().to_string()),
                            alt: "Airy sidebar".to_owned(),
                            title: None,
                            caption: None,
                        },
                    },
                },
            ]),
        )
        .await;
    assert_eq!(
        shown,
        Outcome::Text("shown to the owner in the chat".to_owned())
    );
    let reply = history(&daemon, bot).await.pop().unwrap();
    let Some(UiComponent::UiOptions { options, .. }) =
        reply.parts.iter().find_map(|part| match part {
            Part::Ui(component) => Some(component),
            _ => None,
        })
    else {
        panic!("expected design options, got {reply:?}");
    };
    assert_eq!(options[1].id, "b");
    assert!(
        matches!(
            &options[1].preview,
            UiOptionPreview::Image { media: UiMedia { source: MediaSource::Attachment { mime_type, size: 9, .. }, .. } }
                if mime_type == "image/png"
        ),
        "{options:?}"
    );

    let other = |id: &str| html_option(id, "<p>b</p>", None);
    for (options, reason) in [
        (vec![card("<p>a</p>")], "2 to 4"),
        (
            vec![
                card("<p>a</p>"),
                other("b"),
                other("c"),
                other("d"),
                other("e"),
            ],
            "2 to 4",
        ),
        (vec![card("<p>a</p>"), other("a")], "unique id"),
        (vec![card("<p>a</p>"), other(" ")], "unique id"),
        (
            vec![card(r#"<p>a</p><SCRIPT>alert(1)</SCRIPT>"#), other("b")],
            "<script",
        ),
        (
            vec![card(r#"<a href="JavaScript:alert(1)">x</a>"#), other("b")],
            "javascript:",
        ),
        (
            vec![card(r#"<iframe src="https://example.com">"#), other("b")],
            "<iframe",
        ),
        (
            vec![card(&"a".repeat(64 * 1024 + 1)), other("b")],
            "1 byte to 64 KiB",
        ),
        (vec![card("   "), other("b")], "1 byte to 64 KiB"),
        (
            vec![html_option("a", "<p>a</p>", Some(40)), other("b")],
            "height",
        ),
    ] {
        let refused = daemon.act(bot, design_options(options)).await;
        assert!(
            matches!(&refused, Outcome::Failed(text) if text.contains(reason)),
            "{reason}: {refused:?}"
        );
    }

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn render_ui_stores_media_as_attachments_and_the_setting_controls_the_rule() {
    let (dir, daemon, _host) = start("ui", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Shower").await;
    let settings = daemon.request(BotsRequest::Settings).await;
    assert_eq!(settings, BotsResponse::Settings(BotSettings::default()));

    let shot = dir.join("shot.png");
    std::fs::write(&shot, b"\x89PNG fake").unwrap();
    let shown = daemon
        .act(bot, image(MediaSource::Path(shot.display().to_string())))
        .await;
    assert_eq!(
        shown,
        Outcome::Text("shown to the owner in the chat".to_owned())
    );
    let first = daemon.agent.prompts()[0].clone();
    assert!(first.contains("Generative UI (required)"), "{first}");

    let reply = history(&daemon, bot).await.pop().unwrap();
    assert_eq!(reply.role, Role::Bot);
    let component = reply
        .parts
        .iter()
        .find_map(|part| match part {
            Part::Ui(component) => Some(component.clone()),
            _ => None,
        })
        .expect("the reply keeps the component");
    assert!(
        !reply
            .parts
            .iter()
            .any(|part| matches!(part, Part::Tool { .. })),
        "{reply:?}"
    );
    let UiComponent::Image { media } = component else {
        panic!("expected an image, got {component:?}");
    };
    let MediaSource::Attachment {
        id,
        mime_type,
        size,
    } = media.source
    else {
        panic!("a local path must become an attachment");
    };
    assert_eq!((mime_type.as_str(), size), ("image/png", 9));
    let served = daemon.request(BotsRequest::Attachment { bot, id }).await;
    assert!(
        matches!(&served, BotsResponse::Attachment { mime_type, data, .. } if mime_type == "image/png" && data.as_slice() == b"\x89PNG fake"),
        "{served:?}"
    );

    for (source, reason) in [
        (
            MediaSource::Path("shot.png".to_owned()),
            "not an absolute path",
        ),
        (
            MediaSource::Path(dir.join("providers.toml").display().to_string()),
            "not a supported image",
        ),
        (
            MediaSource::Url("ftp://example.com/a.png".to_owned()),
            "not an http(s) URL",
        ),
    ] {
        let refused = daemon.act(bot, image(source)).await;
        assert!(
            matches!(&refused, Outcome::Failed(text) if text.contains(reason)),
            "{reason}: {refused:?}"
        );
    }

    let off = daemon
        .request(BotsRequest::SetSettings(BotSettings {
            generative_ui: false,
        }))
        .await;
    assert_eq!(
        off,
        BotsResponse::Settings(BotSettings {
            generative_ui: false,
        })
    );
    let visible = history(&daemon, bot).await;
    let sessions = daemon.agent.prompts().len();
    turn(&daemon, bot, "plain").await;
    assert_eq!(history(&daemon, bot).await[..visible.len()], visible);
    let fresh = daemon.agent.prompts()[sessions].clone();
    assert!(fresh.contains("<mango-context>"), "{fresh}");
    assert!(!fresh.contains("Generative UI (required)"), "{fresh}");

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

fn tool(name: &str, input: &Value) -> Action {
    Action::ToolCall {
        name: name.to_owned(),
        input: input.to_string(),
    }
}

fn render_custom(slug: &str, data: &Value) -> Action {
    Action::RenderUi(UiComponent::Custom {
        slug: slug.to_owned(),
        name: String::new(),
        format: 0,
        template: String::new(),
        data: data.to_string(),
    })
}

fn said(outcome: &Outcome) -> &str {
    match outcome {
        Outcome::Text(text) | Outcome::Failed(text) => text,
        Outcome::Image { .. } | Outcome::Picture { .. } => "",
    }
}

async fn components(daemon: &Daemon) -> Vec<mango_protocol::bots::CustomComponent> {
    match daemon.request(BotsRequest::ListCustomComponents).await {
        BotsResponse::CustomComponents(components) => components,
        other => panic!("expected CustomComponents, got {other:?}"),
    }
}

fn last_custom(messages: &[ChatMessage]) -> UiComponent {
    messages
        .iter()
        .rev()
        .flat_map(|message| message.parts.iter())
        .find_map(|part| match part {
            Part::Ui(component @ UiComponent::Custom { .. }) => Some(component.clone()),
            _ => None,
        })
        .expect("a custom card in the history")
}

#[tokio::test]
async fn custom_components_are_saved_rendered_as_snapshots_and_guarded_by_owner() {
    let (dir, daemon, _host) = start("custom-ui", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Reporter").await;
    let other = daemon.create_bot("Other").await;
    let mut watcher = Client::connect_unix(&daemon.socket).await.unwrap();
    let (accepted, mut reports) = watcher
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);

    let saved = daemon
        .act(
            bot,
            tool(
                "ui_component_save",
                &json!({
                    "slug": "deploy-status",
                    "name": "Deploy status",
                    "props": [{ "name": "service", "kind": "text", "required": true }],
                    "template": { "type": "text", "text": "{{service}} is live" },
                    "sample_data": { "service": "api" },
                }),
            ),
        )
        .await;
    assert!(
        said(&saved).contains("\"saved\":\"deploy-status\""),
        "{saved:?}"
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        while !matches!(
            reports.next().await.unwrap().unwrap(),
            BotEvent::CustomComponentsChanged
        ) {}
    })
    .await
    .expect("watchers hear about the new component");

    let shown = daemon
        .act(
            bot,
            render_custom("deploy-status", &json!({ "service": "api" })),
        )
        .await;
    assert_eq!(said(&shown), "shown to the owner in the chat");
    let first = last_custom(&history(&daemon, bot).await);
    assert_eq!(
        first,
        UiComponent::Custom {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            format: 1,
            template: r#"{"text":"{{service}} is live","type":"text"}"#.to_owned(),
            data: r#"{"service":"api"}"#.to_owned(),
        }
    );

    let edited = daemon
        .act(
            bot,
            tool(
                "ui_component_save",
                &json!({ "slug": "deploy-status", "template": { "type": "badge", "text": "{{service}}" } }),
            ),
        )
        .await;
    assert!(said(&edited).contains("saved"), "{edited:?}");
    let messages = history(&daemon, bot).await;
    assert!(
        messages
            .iter()
            .any(|message| message.parts.contains(&Part::Ui(first.clone()))),
        "the earlier card keeps the template it was rendered with"
    );

    for (action, reason) in [
        (
            render_custom("deploy-status", &json!({})),
            "missing the required prop service",
        ),
        (
            render_custom("nope", &json!({})),
            "there is no custom component nope",
        ),
    ] {
        let refused = daemon.act(bot, action).await;
        assert!(
            matches!(&refused, Outcome::Failed(text) if text.contains(reason)),
            "{reason}: {refused:?}"
        );
    }

    let listed = daemon
        .act(other, tool("ui_component_list", &json!({})))
        .await;
    let listed: Value = serde_json::from_str(said(&listed)).unwrap();
    assert_eq!(listed[0]["editable"], json!(false));
    assert_eq!(listed[0]["created_by"], json!(format!("bot {}", bot.0)));
    let foreign = daemon
        .act(
            other,
            tool("ui_component_delete", &json!({ "slug": "deploy-status" })),
        )
        .await;
    assert!(
        said(&foreign).contains("belongs to another agent"),
        "{foreign:?}"
    );
    let reused = daemon
        .act(
            other,
            render_custom("deploy-status", &json!({ "service": "web" })),
        )
        .await;
    assert_eq!(said(&reused), "shown to the owner in the chat");

    let edited = components(&daemon).await.remove(0);
    let stale = daemon
        .request(BotsRequest::SaveCustomComponent {
            spec: edited.spec.clone(),
            base_updated_at_ms: Some(edited.updated_at_ms - 1),
        })
        .await;
    assert!(
        matches!(&stale, BotsResponse::Error(mango_protocol::bots::BotsError::Refused(text)) if text.contains("changed since you opened it")),
        "{stale:?}"
    );
    match daemon
        .request(BotsRequest::SetCustomComponentEnabled {
            slug: "deploy-status".to_owned(),
            enabled: false,
        })
        .await
    {
        BotsResponse::CustomComponent(component) => {
            assert_eq!(component.created_by_bot, Some(bot));
            assert!(!component.spec.enabled);
            assert_eq!(component.spec.template, edited.spec.template);
        }
        other => panic!("expected CustomComponent, got {other:?}"),
    }
    let kept = daemon
        .act(
            bot,
            tool("ui_component_delete", &json!({ "slug": "deploy-status" })),
        )
        .await;
    assert!(
        said(&kept).contains("only the owner can delete it"),
        "{kept:?}"
    );
    daemon
        .act(
            bot,
            tool(
                "ui_component_save",
                &json!({ "slug": "deploy-status", "name": "Deploys" }),
            ),
        )
        .await;
    assert!(
        !components(&daemon).await[0].spec.enabled,
        "agents cannot turn it back on"
    );
    let off = daemon
        .act(
            bot,
            render_custom("deploy-status", &json!({ "service": "api" })),
        )
        .await;
    assert!(said(&off).contains("turned off"), "{off:?}");

    let owned = CustomComponentSpec {
        slug: "owner-card".to_owned(),
        name: "Owner card".to_owned(),
        description: String::new(),
        props: vec![ComponentProp {
            name: "title".to_owned(),
            kind: PropKind::Text,
            required: false,
            description: String::new(),
        }],
        template: r#"{"type":"text","text":"{{title}}"}"#.to_owned(),
        sample_data: String::new(),
        enabled: true,
    };
    match daemon
        .request(BotsRequest::SaveCustomComponent {
            spec: owned,
            base_updated_at_ms: None,
        })
        .await
    {
        BotsResponse::CustomComponent(component) => assert_eq!(component.created_by_bot, None),
        other => panic!("expected CustomComponent, got {other:?}"),
    }
    let theirs = daemon
        .act(
            bot,
            tool(
                "ui_component_save",
                &json!({ "slug": "owner-card", "name": "Mine" }),
            ),
        )
        .await;
    assert!(said(&theirs).contains("belongs to the owner"), "{theirs:?}");
    let invalid = daemon
        .request(BotsRequest::SaveCustomComponent {
            base_updated_at_ms: None,
            spec: CustomComponentSpec {
                slug: "bad".to_owned(),
                name: "Bad".to_owned(),
                description: String::new(),
                props: Vec::new(),
                template: r#"{"type":"link","label":"x","href":"javascript:alert(1)"}"#.to_owned(),
                sample_data: String::new(),
                enabled: true,
            },
        })
        .await;
    assert!(
        matches!(&invalid, BotsResponse::Error(mango_protocol::bots::BotsError::Refused(text)) if text.contains("https://")),
        "{invalid:?}"
    );

    assert_eq!(
        daemon.request(BotsRequest::Delete(bot)).await,
        BotsResponse::Accepted
    );
    let left = components(&daemon).await;
    assert_eq!(left.len(), 2);
    assert!(
        left.iter()
            .all(|component| component.created_by_bot.is_none())
    );
    assert_eq!(
        daemon
            .request(BotsRequest::DeleteCustomComponent(
                "deploy-status".to_owned()
            ))
            .await,
        BotsResponse::Accepted
    );
    assert!(
        matches!(last_custom(&history(&daemon, other).await), UiComponent::Custom { slug, .. } if slug == "deploy-status")
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

const PNG_1X2: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 2, 8, 2, 0,
    0, 0, 22, 227, 33, 112, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 0, 2, 255, 1, 8,
    0, 1, 255, 217, 144, 187, 53, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

async fn gallery(daemon: &Daemon, bot: BotId) -> Vec<ImageGeneration> {
    match daemon.request(BotsRequest::Gallery(bot)).await {
        BotsResponse::Gallery(items) => items,
        other => panic!("expected Gallery, got {other:?}"),
    }
}

fn generations(messages: &[ChatMessage]) -> Vec<ImageGeneration> {
    messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            Part::Generation(generation) => Some(generation.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn native_image_blocks_land_in_the_chat_and_gallery_and_sync_feedback() {
    let (dir, daemon, _host) = start("images", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Painter").await;
    let mut watcher = Client::connect_unix(&daemon.socket).await.unwrap();
    let (accepted, mut reports) = watcher
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);
    turn(&daemon, bot, "draw").await;
    let shown = generations(&history(&daemon, bot).await);
    assert_eq!(shown.len(), 1, "{shown:?}");
    let drawn = &shown[0];
    assert_eq!(drawn.status, GenerationStatus::Done);
    assert_eq!(drawn.prompt, "draw");
    assert_eq!(drawn.revised_prompt.as_deref(), Some("a red apple"));
    assert_eq!(drawn.tool, "Image generation");
    let image = drawn.image.clone().unwrap();
    assert_eq!(
        (image.mime_type.as_str(), image.width, image.height),
        ("image/png", 1, 2)
    );
    match daemon
        .request(BotsRequest::Attachment {
            bot,
            id: image.attachment_id.clone(),
        })
        .await
    {
        BotsResponse::Attachment {
            mime_type, data, ..
        } => {
            assert_eq!(mime_type, "image/png");
            assert_eq!(data.len() as u64, image.size);
        }
        other => panic!("expected Attachment, got {other:?}"),
    }
    assert_eq!(gallery(&daemon, bot).await, shown);
    let done = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(event) = reports.next().await {
            if let BotEvent::Generated { generation, .. } = event.unwrap()
                && generation.status == GenerationStatus::Done
            {
                return generation;
            }
        }
        panic!("the watch stream ended");
    })
    .await
    .unwrap();
    assert_eq!(done.id, drawn.id);

    assert_eq!(
        daemon
            .request(BotsRequest::RateGeneration {
                bot,
                id: drawn.id,
                feedback: Some(Feedback::Good),
            })
            .await,
        BotsResponse::Accepted
    );
    assert_eq!(
        gallery(&daemon, bot).await[0].feedback,
        Some(Feedback::Good)
    );
    assert_eq!(
        generations(&history(&daemon, bot).await)[0].feedback,
        Some(Feedback::Good)
    );

    assert_eq!(
        daemon
            .request(BotsRequest::DeleteGeneration { bot, id: drawn.id })
            .await,
        BotsResponse::Accepted
    );
    assert!(gallery(&daemon, bot).await.is_empty());
    let removed = generations(&history(&daemon, bot).await);
    assert!(
        matches!(&removed[0].status, GenerationStatus::Failed(_)),
        "{removed:?}"
    );
    assert!(removed[0].image.is_none());
    assert!(matches!(
        daemon
            .request(BotsRequest::Attachment {
                bot,
                id: image.attachment_id
            })
            .await,
        BotsResponse::Error(_)
    ));
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn extra_and_broken_tool_images_stay_with_their_own_call() {
    let (dir, daemon, _host) = start("image-calls", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Painter").await;
    turn(&daemon, bot, "draw-pair").await;
    let shown = generations(&history(&daemon, bot).await);
    assert_eq!(shown.len(), 3, "{shown:?}");
    let first = shown
        .iter()
        .find(|generation| {
            generation
                .image
                .as_ref()
                .is_some_and(|image| image.mime_type == "image/png")
        })
        .unwrap();
    let sibling = shown
        .iter()
        .find(|generation| {
            generation
                .image
                .as_ref()
                .is_some_and(|image| image.mime_type == "image/gif")
        })
        .unwrap();
    assert_eq!(
        (first.status.clone(), sibling.status.clone()),
        (GenerationStatus::Done, GenerationStatus::Done)
    );
    assert_eq!(
        (sibling.tool.as_str(), sibling.prompt.as_str()),
        (first.tool.as_str(), first.prompt.as_str())
    );
    let other = shown
        .iter()
        .find(|generation| generation.image.is_none())
        .unwrap();
    assert!(
        matches!(other.status, GenerationStatus::Failed(_)),
        "{other:?}"
    );

    turn(&daemon, bot, "draw-broken").await;
    let broken = generations(&history(&daemon, bot).await).pop().unwrap();
    assert_eq!(
        broken.status,
        GenerationStatus::Failed("the file is not a PNG, JPEG, WebP or GIF image".to_owned())
    );
    assert!(broken.finished_at_ms.is_some());
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn saved_file_generations_complete_from_the_reply_or_fail_honestly() {
    let (dir, daemon, _host) = start("saved-images", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Sketcher").await;
    turn(&daemon, bot, "subagent").await;
    turn(&daemon, bot, "subagent-lost").await;
    let shown = generations(&history(&daemon, bot).await);
    assert_eq!(shown.len(), 2, "{shown:?}");
    assert_eq!(shown[0].status, GenerationStatus::Done);
    assert_eq!(shown[0].prompt, "an apple");
    assert_eq!(shown[0].tool, "image-generator");
    assert_eq!(shown[0].image.as_ref().map(|image| image.height), Some(2));
    assert_eq!(
        shown[1].status,
        GenerationStatus::Failed("the image did not come back in this reply".to_owned())
    );
    let listed = gallery(&daemon, bot).await;
    assert_eq!(
        listed.iter().map(|item| item.id).collect::<Vec<_>>(),
        vec![shown[1].id, shown[0].id]
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn publish_image_brings_saved_files_in_and_refuses_unsafe_ones() {
    let (dir, daemon, _host) = start("publish-image", Duration::from_secs(3600)).await;
    let bot = daemon.create_bot("Framer").await;
    let source = dir.join("pear.png");
    std::fs::write(&source, PNG_1X2).unwrap();
    let published = daemon
        .act(
            bot,
            Action::PublishImage {
                path: source.display().to_string(),
                prompt: Some("a pear".to_owned()),
            },
        )
        .await;
    assert!(
        matches!(&published, Outcome::Text(text) if text.contains("chat and gallery")),
        "{published:?}"
    );
    let listed = gallery(&daemon, bot).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].prompt, "a pear");
    assert_eq!(listed[0].status, GenerationStatus::Done);
    assert_eq!(generations(&history(&daemon, bot).await), listed);

    let link = dir.join("link.png");
    std::os::unix::fs::symlink(&source, &link).unwrap();
    let script = dir.join("notes.png");
    std::fs::write(&script, b"#!/bin/sh").unwrap();
    for path in [link, script, PathBuf::from("relative.png")] {
        let refused = daemon
            .act(
                bot,
                Action::PublishImage {
                    path: path.display().to_string(),
                    prompt: None,
                },
            )
            .await;
        assert!(
            matches!(refused, Outcome::Failed(_)),
            "{path:?}: {refused:?}"
        );
    }
    assert_eq!(gallery(&daemon, bot).await.len(), 1);
    let _ = std::fs::remove_dir_all(dir);
}
