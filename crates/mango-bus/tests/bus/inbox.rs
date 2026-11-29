use mango_protocol::bus::Message;

use crate::support::{TempDir, connect, fixture, history, inbox, sent, start_bus, texts};

fn echo(messages: &[Message]) -> Vec<(Option<u64>, u64, &str)> {
    messages
        .iter()
        .map(|message| {
            (
                message.from.map(|session| session.0),
                message.to.0,
                message.text.as_str(),
            )
        })
        .collect()
}

#[tokio::test]
async fn inbox_returns_untaken_messages_oldest_first_and_marks_them_taken() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    for text in ["a", "b", "c"] {
        sent(&mut client, Some(1), 3, false, text).await;
    }

    let messages = inbox(&mut client, 3, false).await;
    assert_eq!(texts(&messages), ["a", "b", "c"]);
    let ids: Vec<u64> = messages.iter().map(|message| message.id.0).collect();
    let mut ascending = ids.clone();
    ascending.sort_unstable();
    assert_eq!(ids, ascending, "the inbox is ordered oldest first");

    assert!(inbox(&mut client, 3, false).await.is_empty());
    assert_eq!(
        echo(&history(&mut client, 3, 10).await.unwrap()),
        [(Some(1), 3, "a"), (Some(1), 3, "b"), (Some(1), 3, "c")],
        "taken messages stay in the history"
    );

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn inbox_leaves_other_sessions_messages_untaken() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    sent(&mut client, Some(1), 3, false, "for three").await;
    sent(&mut client, Some(1), 2, false, "for two").await;

    assert_eq!(texts(&inbox(&mut client, 2, false).await), ["for two"]);
    assert_eq!(texts(&inbox(&mut client, 3, false).await), ["for three"]);

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn messages_survive_a_daemon_restart() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let first = sent(&mut client, Some(1), 2, false, "before").await;
    assert_eq!(texts(&inbox(&mut client, 2, false).await), ["before"]);
    sent(&mut client, Some(1), 2, false, "after").await;
    drop(client);
    daemon.stop().await.unwrap();

    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;
    let messages = inbox(&mut client, 2, false).await;
    assert_eq!(texts(&messages), ["after"]);
    assert_ne!(messages[0].id, first[0]);
    assert_eq!(
        echo(&history(&mut client, 2, 10).await.unwrap()),
        [(Some(1), 2, "before"), (Some(1), 2, "after")]
    );

    daemon.stop().await.unwrap();
}
