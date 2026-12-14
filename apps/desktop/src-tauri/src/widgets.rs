use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use mango_client::ClientError;
use mango_protocol::widgets::{
    Widget, Widgets, WidgetsError, WidgetsEvent, WidgetsRequest, WidgetsResponse,
};
use mango_protocol::{FamilyId, RequestError};
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;
#[cfg(target_os = "ios")]
use tauri::{AppHandle, Emitter, Runtime};
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{CommandError, Connector, Places};

const UNSUPPORTED: &str = "this machine's daemon has no Mango widgets yet; update it";
#[cfg(any(target_os = "ios", test))]
const LINK_SCHEME: &str = "mango://";
#[cfg(target_os = "ios")]
pub const LINK_EVENT: &str = "mango-link";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetDto {
    slug: String,
    spec: Value,
    created_by_bot: Option<u64>,
    created_at_ms: u64,
    updated_at_ms: u64,
    revision: u64,
    last_refresh_ms: Option<u64>,
    last_error: Option<String>,
}

impl From<Widget> for WidgetDto {
    fn from(widget: Widget) -> Self {
        Self {
            spec: serde_json::from_str(&widget.spec).unwrap_or(Value::Null),
            slug: widget.slug,
            created_by_bot: widget.created_by_bot.map(|bot| bot.0),
            created_at_ms: widget.created_at_ms,
            updated_at_ms: widget.updated_at_ms,
            revision: widget.revision,
            last_refresh_ms: widget.refresh.last_refresh_ms,
            last_error: widget.refresh.last_error,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetListing {
    widgets: Vec<WidgetDto>,
    unsupported: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WidgetsEventDto {
    Created { widget: WidgetDto },
    Updated { widget: WidgetDto },
    DataChanged { widget: WidgetDto },
    Deleted { slug: String },
    Resync,
    Ended { reason: String },
}

impl From<WidgetsEvent> for WidgetsEventDto {
    fn from(event: WidgetsEvent) -> Self {
        match event {
            WidgetsEvent::Created(widget) => Self::Created {
                widget: widget.into(),
            },
            WidgetsEvent::Updated(widget) => Self::Updated {
                widget: widget.into(),
            },
            WidgetsEvent::DataChanged(widget) => Self::DataChanged {
                widget: widget.into(),
            },
            WidgetsEvent::Deleted { slug } => Self::Deleted { slug },
            WidgetsEvent::Resync => Self::Resync,
        }
    }
}

#[derive(Default)]
pub struct WidgetWatchers {
    next: AtomicU64,
    tasks: Arc<Mutex<HashMap<u64, JoinHandle<()>>>>,
}

impl WidgetWatchers {
    fn tasks(&self) -> MutexGuard<'_, HashMap<u64, JoinHandle<()>>> {
        self.tasks.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for WidgetWatchers {
    fn drop(&mut self) {
        for (_, task) in self.tasks().drain() {
            task.abort();
        }
    }
}

#[derive(Default)]
pub struct PendingLink(Mutex<Option<String>>);

#[cfg(target_os = "ios")]
pub fn opened<R: Runtime>(app: &AppHandle<R>, pending: &PendingLink, urls: &[String]) {
    for url in urls.iter().filter(|url| is_link(url)) {
        *pending.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(url.clone());
        if let Err(error) = app.emit(LINK_EVENT, ()) {
            eprintln!("mango link not delivered: {error}");
        }
    }
}

#[cfg(any(target_os = "ios", test))]
fn is_link(url: &str) -> bool {
    url.get(..LINK_SCHEME.len())
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case(LINK_SCHEME))
}

#[tauri::command]
pub fn widget_take_link(pending: State<'_, PendingLink>) -> Option<String> {
    pending
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

#[tauri::command]
pub async fn widgets_list(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<WidgetListing, CommandError> {
    let mut client = places.connector(place)?.connect().await?;
    match client.request::<Widgets>(WidgetsRequest::List).await {
        Ok(WidgetsResponse::Widgets(widgets)) => Ok(WidgetListing {
            widgets: widgets.into_iter().map(WidgetDto::from).collect(),
            unsupported: false,
        }),
        Ok(response) => Err(refused(response)),
        Err(error) if unsupported(&error) => Ok(WidgetListing {
            widgets: Vec::new(),
            unsupported: true,
        }),
        Err(error) => Err(error.into()),
    }
}

#[tauri::command]
pub async fn widget_get(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<WidgetDto, CommandError> {
    widget(&places.connector(place)?, WidgetsRequest::Get { slug }).await
}

#[tauri::command]
pub async fn widget_create(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    spec: Value,
) -> Result<WidgetDto, CommandError> {
    let body = WidgetsRequest::Create {
        slug,
        spec: spec.to_string(),
        created_by_bot: None,
    };
    widget(&places.connector(place)?, body).await
}

#[tauri::command]
pub async fn widget_update(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    patch: Value,
) -> Result<WidgetDto, CommandError> {
    let body = WidgetsRequest::Update {
        slug,
        patch: patch.to_string(),
    };
    widget(&places.connector(place)?, body).await
}

#[tauri::command]
pub async fn widget_set_data(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    data: Value,
    merge: bool,
) -> Result<WidgetDto, CommandError> {
    let body = WidgetsRequest::SetData {
        slug,
        data: data.to_string(),
        merge,
    };
    widget(&places.connector(place)?, body).await
}

#[tauri::command]
pub async fn widget_apply_action(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    action: Value,
) -> Result<WidgetDto, CommandError> {
    let body = WidgetsRequest::ApplyAction {
        slug,
        action: action.to_string(),
    };
    widget(&places.connector(place)?, body).await
}

#[tauri::command]
pub async fn widget_refresh(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<WidgetDto, CommandError> {
    widget(&places.connector(place)?, WidgetsRequest::Refresh { slug }).await
}

#[tauri::command]
pub async fn widget_delete(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<(), CommandError> {
    match request(&places.connector(place)?, WidgetsRequest::Delete { slug }).await? {
        WidgetsResponse::Deleted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn widgets_watch(
    places: State<'_, Places>,
    watchers: State<'_, WidgetWatchers>,
    place: PlaceId,
    events: Channel<WidgetsEventDto>,
) -> Result<u64, CommandError> {
    let connector = places.connector(place)?;
    let id = watchers.next.fetch_add(1, Ordering::Relaxed) + 1;
    let tasks = watchers.tasks.clone();
    let (ready, started) = tokio::sync::oneshot::channel();
    {
        let mut running = watchers.tasks();
        let task = tokio::spawn(async move {
            if let Some(reason) = follow(connector, &events, ready).await {
                let _ = events.send(WidgetsEventDto::Ended { reason });
            }
            tasks
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&id);
        });
        running.insert(id, task);
    }
    match started.await {
        Ok(Ok(())) => Ok(id),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(CommandError::Refused(
            "the widgets watch ended before starting".to_owned(),
        )),
    }
}

#[tauri::command]
pub fn widgets_unwatch(watchers: State<'_, WidgetWatchers>, watcher: u64) {
    if let Some(task) = watchers.tasks().remove(&watcher) {
        task.abort();
    }
}

async fn follow(
    connector: Connector,
    events: &Channel<WidgetsEventDto>,
    ready: tokio::sync::oneshot::Sender<Result<(), CommandError>>,
) -> Option<String> {
    let mut client = match connector.connect().await {
        Ok(client) => client,
        Err(error) => {
            let _ = ready.send(Err(error.into()));
            return None;
        }
    };
    let mut stream = match client
        .request_stream::<Widgets>(WidgetsRequest::Watch)
        .await
    {
        Ok((WidgetsResponse::Watching, stream)) => stream,
        Ok((response, _)) => {
            let _ = ready.send(Err(refused(response)));
            return None;
        }
        Err(error) if unsupported(&error) => {
            let _ = ready.send(Err(CommandError::Refused(UNSUPPORTED.to_owned())));
            return None;
        }
        Err(error) => {
            let _ = ready.send(Err(error.into()));
            return None;
        }
    };
    let _ = ready.send(Ok(()));
    loop {
        match stream.next().await {
            Some(Ok(event)) => {
                if events.send(event.into()).is_err() {
                    return None;
                }
            }
            Some(Err(error)) => return Some(error.to_string()),
            None => return Some("the daemon closed the widgets watch".to_owned()),
        }
    }
}

async fn widget(connector: &Connector, body: WidgetsRequest) -> Result<WidgetDto, CommandError> {
    match request(connector, body).await? {
        WidgetsResponse::Widget(widget) => Ok(widget.into()),
        _ => Err(CommandError::Unexpected),
    }
}

async fn request(
    connector: &Connector,
    body: WidgetsRequest,
) -> Result<WidgetsResponse, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Widgets>(body).await {
        Ok(WidgetsResponse::Error(error)) => Err(rejected(error)),
        Ok(response) => Ok(response),
        Err(error) if unsupported(&error) => Err(CommandError::Refused(UNSUPPORTED.to_owned())),
        Err(error) => Err(error.into()),
    }
}

fn rejected(error: WidgetsError) -> CommandError {
    CommandError::Refused(error.to_string())
}

fn refused(response: WidgetsResponse) -> CommandError {
    match response {
        WidgetsResponse::Error(error) => rejected(error),
        _ => CommandError::Unexpected,
    }
}

fn unsupported(error: &ClientError) -> bool {
    match error {
        ClientError::Failure(RequestError::UnsupportedFamily(family)) => {
            *family == FamilyId::WIDGETS
        }
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)) => {
            mismatch.family == FamilyId::WIDGETS
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::BotId;
    use mango_protocol::widgets::RefreshStatus;

    use super::*;

    #[test]
    fn widgets_and_events_keep_their_json_shape() {
        let widget = Widget {
            slug: "pickleball".to_owned(),
            spec: r#"{"title":"Pickleball","state":{"home":4}}"#.to_owned(),
            created_by_bot: Some(BotId(7)),
            created_at_ms: 1,
            updated_at_ms: 2,
            revision: 3,
            refresh: RefreshStatus {
                last_refresh_ms: None,
                last_error: Some("timeout".to_owned()),
            },
        };
        assert_eq!(
            serde_json::to_value(WidgetsEventDto::from(WidgetsEvent::DataChanged(widget))).unwrap(),
            serde_json::json!({
                "type": "dataChanged",
                "widget": {
                    "slug": "pickleball",
                    "spec": { "title": "Pickleball", "state": { "home": 4 } },
                    "createdByBot": 7,
                    "createdAtMs": 1,
                    "updatedAtMs": 2,
                    "revision": 3,
                    "lastRefreshMs": null,
                    "lastError": "timeout",
                },
            })
        );
        assert_eq!(
            serde_json::to_value(WidgetsEventDto::from(WidgetsEvent::Deleted {
                slug: "a".to_owned()
            }))
            .unwrap(),
            serde_json::json!({ "type": "deleted", "slug": "a" })
        );
    }

    #[test]
    fn only_mango_links_are_routed() {
        assert!(is_link("mango://bot/host/7?prompt=hi"));
        assert!(is_link("MANGO://widget/host/a"));
        assert!(!is_link("https://example.com"));
        assert!(!is_link("file:///tmp/a.txt"));
        assert!(!is_link("mango:"));
    }
}
