use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use mango_daemon::{Caller, EventSink, Service};
use mango_protocol::bots::BotId;
use mango_protocol::widgets::{
    MAX_SPEC_BYTES, MAX_VALUE_BYTES, MAX_WIDGETS, Widget, Widgets, WidgetsError, WidgetsEvent,
    WidgetsRequest, WidgetsResponse,
};
use serde_json::{Map, Value};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;

use crate::eval::{self, Effect};
use crate::fetch::{self, NoResolver, Resolver};
use crate::schema::{self, Source};
use crate::store::{Store, Stored, now_ms, validate_slug};

const EVENT_BUFFER: usize = 64;

#[derive(Debug, thiserror::Error)]
#[error("cannot open the widgets folder {path}: {source}")]
pub struct OpenError {
    path: String,
    source: io::Error,
}

#[derive(Clone)]
pub struct WidgetsService {
    shared: Arc<Shared>,
}

struct Shared {
    store: Store,
    widgets: Mutex<BTreeMap<String, Stored>>,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    events: broadcast::Sender<WidgetsEvent>,
    refreshers: Mutex<HashMap<String, JoinHandle<()>>>,
    resolver: Box<dyn Resolver>,
    http: reqwest::Client,
}

impl Drop for Shared {
    fn drop(&mut self) {
        for (_, task) in self.refreshers().drain() {
            task.abort();
        }
    }
}

impl WidgetsService {
    pub fn open(root: &Path) -> Result<Self, OpenError> {
        Self::open_with(root, NoResolver)
    }

    pub fn open_with(root: &Path, resolver: impl Resolver) -> Result<Self, OpenError> {
        let failed = |source| OpenError {
            path: root.display().to_string(),
            source,
        };
        let store = Store::open(root).map_err(failed)?;
        let widgets = store.load_all().map_err(failed)?;
        let sources: Vec<(String, Source)> = widgets
            .values()
            .map(|stored| (stored.slug.clone(), source_of(&stored.spec)))
            .collect();
        let service = Self {
            shared: Arc::new(Shared {
                store,
                widgets: Mutex::new(widgets),
                locks: Mutex::new(HashMap::new()),
                events: broadcast::channel(EVENT_BUFFER).0,
                refreshers: Mutex::new(HashMap::new()),
                resolver: Box::new(resolver),
                http: fetch::client(),
            }),
        };
        for (slug, source) in sources {
            service.schedule(&slug, &source);
        }
        Ok(service)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<WidgetsEvent> {
        self.shared.events.subscribe()
    }

    async fn respond(
        &self,
        request: WidgetsRequest,
        events: EventSink<Widgets>,
    ) -> Result<WidgetsResponse, WidgetsError> {
        match request {
            WidgetsRequest::List => Ok(WidgetsResponse::Widgets(
                self.shared
                    .widgets()
                    .values()
                    .map(Stored::to_widget)
                    .collect(),
            )),
            WidgetsRequest::Get { slug } => self.current(&slug).map(WidgetsResponse::Widget),
            WidgetsRequest::Create {
                slug,
                spec,
                created_by_bot,
            } => self
                .create(&slug, &spec, created_by_bot)
                .await
                .map(WidgetsResponse::Widget),
            WidgetsRequest::Update { slug, patch } => self
                .update(&slug, &patch)
                .await
                .map(WidgetsResponse::Widget),
            WidgetsRequest::Delete { slug } => self.delete(&slug).await,
            WidgetsRequest::SetData { slug, data, merge } => self
                .set_data(&slug, &data, merge)
                .await
                .map(WidgetsResponse::Widget),
            WidgetsRequest::ApplyAction { slug, action } => self
                .apply_action(&slug, &action)
                .await
                .map(WidgetsResponse::Widget),
            WidgetsRequest::Refresh { slug } => {
                self.refresh(&slug).await.map(WidgetsResponse::Widget)
            }
            WidgetsRequest::Watch => Ok(self.watch(events)),
        }
    }

    fn current(&self, slug: &str) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        self.shared
            .widgets()
            .get(slug)
            .map(Stored::to_widget)
            .ok_or_else(|| WidgetsError::UnknownWidget(slug.to_owned()))
    }

    fn stored(&self, slug: &str) -> Result<Stored, WidgetsError> {
        self.shared
            .widgets()
            .get(slug)
            .cloned()
            .ok_or_else(|| WidgetsError::UnknownWidget(slug.to_owned()))
    }

    async fn create(
        &self,
        slug: &str,
        spec: &str,
        created_by_bot: Option<BotId>,
    ) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        let (spec, source) = prepare(parse_json(spec, "spec")?)?;
        let lock = self.shared.lock(slug);
        let _exclusive = lock.lock().await;
        if self.shared.widgets().len() >= MAX_WIDGETS {
            return Err(WidgetsError::TooLarge(format!(
                "a machine keeps at most {MAX_WIDGETS} widgets; delete one first"
            )));
        }
        let now = now_ms();
        let stored = Stored {
            slug: slug.to_owned(),
            spec,
            created_by_bot: created_by_bot.map(|bot| bot.0),
            created_at_ms: now,
            updated_at_ms: now,
            revision: 1,
            last_refresh_ms: None,
            last_error: None,
        };
        let written = stored.clone();
        self.blocking(move |store| store.create(&written)).await?;
        let widget = self.publish(stored, WidgetsEvent::Created);
        self.schedule(slug, &source);
        Ok(widget)
    }

    async fn update(&self, slug: &str, patch: &str) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        let patch = parse_json(patch, "patch")?;
        let lock = self.shared.lock(slug);
        let _exclusive = lock.lock().await;
        let mut stored = self.stored(slug)?;
        let before = source_of(&stored.spec);
        let mut spec = stored.spec.clone();
        eval::merge_top(&mut spec, patch)?;
        let (spec, source) = prepare(spec)?;
        stored.spec = spec;
        stored.updated_at_ms = now_ms();
        stored.revision += 1;
        let widget = self.commit(stored, WidgetsEvent::Updated).await?;
        if source != before {
            self.schedule(slug, &source);
        }
        Ok(widget)
    }

    async fn set_data(&self, slug: &str, data: &str, merge: bool) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        let data = parse_json(data, "data")?;
        if !data.is_object() {
            return Err(WidgetsError::Invalid(
                "data must be a JSON object".to_owned(),
            ));
        }
        let lock = self.shared.lock(slug);
        let _exclusive = lock.lock().await;
        let mut stored = self.stored(slug)?;
        let mut next = if merge {
            stored.spec["data"].clone()
        } else {
            Value::Object(Map::new())
        };
        eval::merge_top(&mut next, data)?;
        check_value_size(&next, "data")?;
        stored.spec["data"] = next;
        stored.revision += 1;
        self.commit(stored, WidgetsEvent::DataChanged).await
    }

    async fn apply_action(&self, slug: &str, action: &str) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        let action = schema::parse_action(action)?;
        let lock = self.shared.lock(slug);
        let exclusive = lock.lock().await;
        let mut stored = self.stored(slug)?;
        let mut state = stored.spec["state"].clone();
        match eval::apply(&mut state, &action)? {
            Effect::Unchanged => Ok(stored.to_widget()),
            Effect::Refresh => {
                drop(exclusive);
                self.refresh(slug).await
            }
            Effect::Changed => {
                check_value_size(&state, "state")?;
                stored.spec["state"] = state;
                stored.revision += 1;
                self.commit(stored, WidgetsEvent::DataChanged).await
            }
        }
    }

    async fn refresh(&self, slug: &str) -> Result<Widget, WidgetsError> {
        validate_slug(slug)?;
        let source = source_of(&self.stored(slug)?.spec);
        if source == Source::Manual {
            return self.current(slug);
        }
        let fetched = fetch::fetch(&source, &*self.shared.resolver, &self.shared.http).await;
        let lock = self.shared.lock(slug);
        let _exclusive = lock.lock().await;
        let mut stored = self.stored(slug)?;
        if source_of(&stored.spec) != source {
            return Ok(stored.to_widget());
        }
        let before = (stored.spec["data"].clone(), stored.last_error.clone());
        let outcome = fetched.map(as_data).and_then(|data| {
            check_value_size(&data, "data")
                .map(|()| data)
                .map_err(|error| error.to_string())
        });
        match &outcome {
            Ok(data) => {
                stored.spec["data"] = data.clone();
                stored.last_refresh_ms = Some(now_ms());
                stored.last_error = None;
            }
            Err(error) => stored.last_error = Some(error.clone()),
        }
        let widget = if (&stored.spec["data"], &stored.last_error) == (&before.0, &before.1) {
            let widget = stored.to_widget();
            self.shared.widgets().insert(stored.slug.clone(), stored);
            widget
        } else {
            stored.revision += 1;
            self.commit(stored, WidgetsEvent::DataChanged).await?
        };
        outcome.map(|_| widget).map_err(WidgetsError::Refresh)
    }

    async fn delete(&self, slug: &str) -> Result<WidgetsResponse, WidgetsError> {
        validate_slug(slug)?;
        let lock = self.shared.lock(slug);
        let exclusive = lock.lock().await;
        self.stored(slug)?;
        if let Some(task) = self.shared.refreshers().remove(slug) {
            task.abort();
        }
        let removed = slug.to_owned();
        self.blocking(move |store| store.delete(&removed)).await?;
        self.shared.widgets().remove(slug);
        drop(exclusive);
        let _ = self.shared.events.send(WidgetsEvent::Deleted {
            slug: slug.to_owned(),
        });
        Ok(WidgetsResponse::Deleted)
    }

    async fn commit(
        &self,
        stored: Stored,
        event: fn(Widget) -> WidgetsEvent,
    ) -> Result<Widget, WidgetsError> {
        let written = stored.clone();
        self.blocking(move |store| store.save(&written)).await?;
        Ok(self.publish(stored, event))
    }

    fn publish(&self, stored: Stored, event: fn(Widget) -> WidgetsEvent) -> Widget {
        let widget = stored.to_widget();
        self.shared.widgets().insert(stored.slug.clone(), stored);
        let _ = self.shared.events.send(event(widget.clone()));
        widget
    }

    fn schedule(&self, slug: &str, source: &Source) {
        let mut tasks = self.shared.refreshers();
        if let Some(task) = tasks.remove(slug) {
            task.abort();
        }
        let Some(interval) = source.interval_secs() else {
            return;
        };
        let weak = Arc::downgrade(&self.shared);
        let owned = slug.to_owned();
        tasks.insert(
            slug.to_owned(),
            tokio::spawn(async move {
                loop {
                    let Some(shared) = weak.upgrade() else {
                        break;
                    };
                    let service = WidgetsService { shared };
                    if let Err(error) = service.refresh(&owned).await {
                        eprintln!("widgets: {owned}: {error}");
                    }
                    drop(service);
                    tokio::time::sleep(Duration::from_secs(interval)).await;
                }
            }),
        );
    }

    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Store) -> Result<T, WidgetsError> + Send + 'static,
    ) -> Result<T, WidgetsError> {
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || work(&shared.store))
            .await
            .map_err(|error| WidgetsError::Storage(error.to_string()))?
    }

    fn watch(&self, events: EventSink<Widgets>) -> WidgetsResponse {
        let mut receiver = self.shared.events.subscribe();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = events.closed() => break,
                    received = receiver.recv() => {
                        let event = match received {
                            Ok(event) => event,
                            Err(broadcast::error::RecvError::Lagged(_)) => WidgetsEvent::Resync,
                            Err(broadcast::error::RecvError::Closed) => break,
                        };
                        if events.send(event).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });
        WidgetsResponse::Watching
    }
}

impl Shared {
    fn widgets(&self) -> MutexGuard<'_, BTreeMap<String, Stored>> {
        self.widgets.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn locks(&self) -> MutexGuard<'_, HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
        self.locks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn refreshers(&self) -> MutexGuard<'_, HashMap<String, JoinHandle<()>>> {
        self.refreshers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn lock(&self, slug: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks().entry(slug.to_owned()).or_default().clone()
    }
}

fn parse_json(text: &str, what: &str) -> Result<Value, WidgetsError> {
    if text.len() > MAX_SPEC_BYTES + 2 * MAX_VALUE_BYTES {
        return Err(WidgetsError::TooLarge(format!(
            "the widget {what} is too large"
        )));
    }
    serde_json::from_str(text)
        .map_err(|error| WidgetsError::Invalid(format!("the widget {what} is not JSON: {error}")))
}

fn prepare(mut spec: Value) -> Result<(Value, Source), WidgetsError> {
    let Value::Object(map) = &mut spec else {
        return Err(WidgetsError::Invalid(
            "the widget spec must be a JSON object".to_owned(),
        ));
    };
    for key in ["data", "state"] {
        if map.get(key).is_none_or(Value::is_null) {
            map.insert(key.to_owned(), Value::Object(Map::new()));
        }
    }
    let mut layout = map.clone();
    layout.remove("data");
    layout.remove("state");
    if Value::Object(layout).to_string().len() > MAX_SPEC_BYTES {
        return Err(WidgetsError::TooLarge(format!(
            "the widget layout is larger than {MAX_SPEC_BYTES} bytes"
        )));
    }
    check_value_size(&map["data"], "data")?;
    check_value_size(&map["state"], "state")?;
    let parsed = schema::parse_spec(&spec)?;
    Ok((spec, parsed.source))
}

fn check_value_size(value: &Value, what: &str) -> Result<(), WidgetsError> {
    if value.to_string().len() > MAX_VALUE_BYTES {
        Err(WidgetsError::TooLarge(format!(
            "the widget {what} is larger than {MAX_VALUE_BYTES} bytes"
        )))
    } else {
        Ok(())
    }
}

fn source_of(spec: &Value) -> Source {
    spec.get("source")
        .cloned()
        .and_then(|source| serde_json::from_value(source).ok())
        .unwrap_or_default()
}

fn attaches_secrets(text: &str) -> bool {
    serde_json::from_str::<Value>(text).is_ok_and(|value| {
        value
            .pointer("/source/vault_headers")
            .and_then(Value::as_object)
            .is_some_and(|headers| !headers.is_empty())
    })
}

fn as_data(value: Value) -> Value {
    match value {
        Value::Object(_) => value,
        other => {
            let mut map = Map::new();
            map.insert("value".to_owned(), other);
            Value::Object(map)
        }
    }
}

impl Service for WidgetsService {
    type Family = Widgets;

    async fn handle(&self, request: WidgetsRequest, events: EventSink<Widgets>) -> WidgetsResponse {
        self.respond(request, events)
            .await
            .unwrap_or_else(WidgetsResponse::Error)
    }

    fn authorize(&self, caller: Caller, request: &WidgetsRequest) -> Result<(), String> {
        if let (
            Caller::Session(session),
            WidgetsRequest::Create { spec: text, .. } | WidgetsRequest::Update { patch: text, .. },
        ) = (caller, request)
            && attaches_secrets(text)
        {
            return Err(format!(
                "session {} may not attach vault secrets to a widget source; ask an agent or the owner",
                session.0
            ));
        }
        let WidgetsRequest::Create { created_by_bot, .. } = request else {
            return Ok(());
        };
        match (caller, created_by_bot) {
            (Caller::Bot(bot), Some(claimed)) if bot == *claimed => Ok(()),
            (Caller::Bot(bot), _) => Err(format!("agent {} must create widgets as itself", bot.0)),
            (_, None) => Ok(()),
            (_, Some(claimed)) => Err(format!(
                "only agent {} may create a widget as itself",
                claimed.0
            )),
        }
    }
}
