use mango_vault::{Entry, EntryChange, EntrySummary, Password};

use super::{Daemon, Host, Watch, within};
use crate::config::PlaceId;
use crate::place::{CommandError, Connector};
use crate::vault::{self, CopyOutcome};

fn entry(name: &str, password: &str) -> Entry {
    Entry {
        name: name.to_owned(),
        user: format!("{name}-user"),
        password: Password::new(password.to_owned()),
        note: format!("{name}-note"),
    }
}

fn summary(name: &str) -> EntrySummary {
    EntrySummary::from(&entry(name, ""))
}

fn connector(watch: &Watch) -> Connector {
    watch.places.connector(PlaceId::local()).unwrap()
}

async fn revealed(connector: &Connector, name: &str) -> String {
    within(vault::password(connector, name.to_owned()))
        .await
        .unwrap()
        .expose()
        .to_owned()
}

async fn listed(connector: &Connector) -> Vec<EntrySummary> {
    within(vault::entries(connector)).await.unwrap()
}

fn refusal<T: std::fmt::Debug>(result: Result<T, CommandError>) -> String {
    match result {
        Err(CommandError::Refused(reason)) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn entry_list_never_carries_a_password_until_reveal() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let watch = Watch::local(&host.socket());
    let connector = connector(&watch);
    for stored in [entry("github", "gh-hunter2"), entry("Aws", "aws-hunter3")] {
        within(vault::add(&connector, stored)).await.unwrap();
    }

    let entries = listed(&connector).await;
    let sent_to_the_webview = serde_json::to_string(&entries).unwrap();

    assert_eq!(entries, vec![summary("Aws"), summary("github")]);
    assert!(
        !sent_to_the_webview.contains("password"),
        "{sent_to_the_webview}"
    );
    assert!(
        !sent_to_the_webview.contains("hunter"),
        "{sent_to_the_webview}"
    );
    assert_eq!(revealed(&connector, "github").await, "gh-hunter2");
    assert_eq!(revealed(&connector, "Aws").await, "aws-hunter3");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn add_edit_and_delete_round_trip_through_the_daemon() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let watch = Watch::local(&host.socket());
    let connector = connector(&watch);
    within(vault::add(&connector, entry("github", "first")))
        .await
        .unwrap();
    let duplicate = within(vault::add(&connector, entry("github", "second"))).await;
    assert_eq!(
        refusal(duplicate),
        "a vault entry named \"github\" already exists"
    );

    let note_only = EntryChange {
        name: "github".to_owned(),
        user: "github-user".to_owned(),
        password: None,
        note: "rotated soon".to_owned(),
    };
    within(vault::update(&connector, "github".to_owned(), note_only))
        .await
        .unwrap();
    assert_eq!(revealed(&connector, "github").await, "first");
    assert_eq!(listed(&connector).await[0].note, "rotated soon");

    let renamed = EntryChange {
        name: "gitlab".to_owned(),
        user: "gitlab-user".to_owned(),
        password: Some(Password::new("second".to_owned())),
        note: "gitlab-note".to_owned(),
    };
    within(vault::update(&connector, "github".to_owned(), renamed))
        .await
        .unwrap();
    assert_eq!(listed(&connector).await, vec![summary("gitlab")]);
    assert_eq!(revealed(&connector, "gitlab").await, "second");

    within(vault::delete(&connector, "gitlab".to_owned()))
        .await
        .unwrap();
    assert!(listed(&connector).await.is_empty());
    let missing = within(vault::delete(&connector, "gitlab".to_owned())).await;
    assert_eq!(refusal(missing), "no vault entry named \"gitlab\"");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn copy_to_the_other_place_asks_before_replacing() {
    let source_host = Host::new();
    let target_host = Host::new();
    let source_daemon = Daemon::sessions(&source_host).await;
    let target_daemon = Daemon::sessions(&target_host).await;
    let source_watch = Watch::local(&source_host.socket());
    let target_watch = Watch::local(&target_host.socket());
    let source = connector(&source_watch);
    let target = connector(&target_watch);
    within(vault::add(&source, entry("github", "copied")))
        .await
        .unwrap();

    let copied = within(vault::copy(&source, &target, "github".to_owned(), false)).await;
    assert_eq!(copied.unwrap(), CopyOutcome::Copied);
    assert_eq!(listed(&target).await, vec![summary("github")]);
    assert_eq!(revealed(&target, "github").await, "copied");
    assert_eq!(listed(&source).await, vec![summary("github")]);
    assert_eq!(revealed(&source, "github").await, "copied");

    let rotated = EntryChange {
        name: "github".to_owned(),
        user: "github-user".to_owned(),
        password: Some(Password::new("rotated".to_owned())),
        note: "github-note".to_owned(),
    };
    within(vault::update(&source, "github".to_owned(), rotated))
        .await
        .unwrap();
    let kept = within(vault::copy(&source, &target, "github".to_owned(), false)).await;
    assert_eq!(kept.unwrap(), CopyOutcome::Exists);
    assert_eq!(revealed(&target, "github").await, "copied");

    let replaced = within(vault::copy(&source, &target, "github".to_owned(), true)).await;
    assert_eq!(replaced.unwrap(), CopyOutcome::Copied);
    assert_eq!(revealed(&target, "github").await, "rotated");
    assert_eq!(listed(&target).await, vec![summary("github")]);

    let missing = within(vault::copy(&source, &target, "aws".to_owned(), false)).await;
    assert_eq!(refusal(missing), "no vault entry named \"aws\"");
    source_daemon.stop().await;
    target_daemon.stop().await;
}
