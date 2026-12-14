use std::collections::VecDeque;
use std::fmt::Write;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use mango_protocol::bots::PageRequest;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::task::JoinHandle;

use crate::cdp::Event;
use crate::family::DisplayError;
use crate::page_input::Page;

pub const EVENTS: &[&str] = &[
    "Network.requestWillBeSent",
    "Network.responseReceived",
    "Network.loadingFinished",
    "Network.loadingFailed",
];
const KEPT: usize = 50;
const LISTED: usize = 20;
const PREVIEW: usize = 300;
const DETAIL: usize = 32 * 1024;
const POST_KEPT: usize = 4 * 1024;
const REDACTED: &str = "[redacted]";
const SECRET_WORDS: [&str; 15] = [
    "password",
    "passwd",
    "pass",
    "pwd",
    "secret",
    "token",
    "otp",
    "cvv",
    "cvc",
    "pin",
    "ssn",
    "credential",
    "cookie",
    "auth",
    "authorization",
];
const SECRET_ENDINGS: [&str; 5] = ["token", "secret", "password", "passwd", "apikey"];
pub const METHODS: [&str; 6] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
pub const MAX_BODY: usize = 64 * 1024;
pub const MAX_RESPONSE: usize = 32 * 1024;
pub const DEFAULT_TIMEOUT_MS: u32 = 10_000;
pub const MAX_TIMEOUT_MS: u32 = 15_000;
const MAX_HEADERS: usize = 20;
const REFUSED_HEADERS: [&str; 9] = [
    "cookie",
    "host",
    "origin",
    "referer",
    "content-length",
    "connection",
    "transfer-encoding",
    "keep-alive",
    "upgrade",
];
pub const RESPONSE_HEADERS: [&str; 8] = [
    "content-type",
    "content-length",
    "content-encoding",
    "cache-control",
    "location",
    "etag",
    "last-modified",
    "retry-after",
];

#[derive(Default)]
pub struct Ring {
    entries: VecDeque<Entry>,
    next: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub id: u32,
    request: String,
    pub method: String,
    pub url: String,
    pub kind: String,
    pub request_headers: Vec<(String, String)>,
    pub post: Option<String>,
    pub status: Option<u16>,
    pub mime: Option<String>,
    pub response_headers: Vec<(String, String)>,
    started: f64,
    pub ms: Option<u64>,
    pub size: Option<u64>,
    pub failed: Option<String>,
    pub finished: bool,
}

#[derive(Clone)]
pub struct Capture {
    ring: Arc<Mutex<Ring>>,
    _task: Arc<Aborting>,
}

struct Aborting(JoinHandle<()>);

impl Drop for Aborting {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[derive(Deserialize)]
struct Body {
    body: String,
    #[serde(rename = "base64Encoded")]
    is_base64: bool,
}

impl Ring {
    pub fn note(&mut self, event: &Event) {
        let params = &event.params;
        let request = params["requestId"].as_str().unwrap_or_default();
        match event.method.as_str() {
            "Network.requestWillBeSent" => {
                let kind = params["type"].as_str().unwrap_or_default();
                if !matches!(kind, "XHR" | "Fetch") {
                    return;
                }
                let sent = &params["request"];
                let method = sent["method"].as_str().unwrap_or("GET").to_owned();
                let url = redact_url(sent["url"].as_str().unwrap_or_default());
                if let Some(entry) = self.find(request) {
                    entry.method = method;
                    entry.url = url;
                    return;
                }
                self.next += 1;
                let mime = header(&sent["headers"], "content-type");
                let post = sent["postData"]
                    .as_str()
                    .map(|post| cut(&redact_body(post, mime.as_deref()), POST_KEPT));
                self.entries.push_back(Entry {
                    id: self.next,
                    request: request.to_owned(),
                    method,
                    url,
                    kind: kind.to_lowercase(),
                    request_headers: redact_headers(&sent["headers"]),
                    post,
                    status: None,
                    mime: None,
                    response_headers: Vec::new(),
                    started: params["timestamp"].as_f64().unwrap_or_default(),
                    ms: None,
                    size: None,
                    failed: None,
                    finished: false,
                });
                while self.entries.len() > KEPT {
                    self.entries.pop_front();
                }
            }
            "Network.responseReceived" => {
                let Some(entry) = self.find(request) else {
                    return;
                };
                let response = &params["response"];
                entry.status = response["status"]
                    .as_u64()
                    .and_then(|status| u16::try_from(status).ok());
                entry.mime = response["mimeType"].as_str().map(str::to_owned);
                entry.response_headers = redact_headers(&response["headers"]);
            }
            "Network.loadingFinished" => {
                let Some(entry) = self.find(request) else {
                    return;
                };
                entry.finished = true;
                entry.size = params["encodedDataLength"].as_f64().map(|size| size as u64);
                entry.ms = elapsed(entry.started, &params["timestamp"]);
            }
            "Network.loadingFailed" => {
                let Some(entry) = self.find(request) else {
                    return;
                };
                entry.failed = Some(if params["canceled"] == true {
                    "canceled".to_owned()
                } else {
                    params["errorText"].as_str().unwrap_or("failed").to_owned()
                });
                entry.ms = elapsed(entry.started, &params["timestamp"]);
            }
            _ => {}
        }
    }

    fn find(&mut self, request: &str) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .rev()
            .find(|entry| entry.request == request)
    }

    pub fn matching(&self, filter: Option<&str>) -> Vec<Entry> {
        let filter = filter.map(str::to_lowercase);
        self.entries
            .iter()
            .filter(|entry| {
                filter.as_deref().is_none_or(|filter| {
                    entry.url.to_lowercase().contains(filter)
                        || entry.method.to_lowercase() == filter
                })
            })
            .cloned()
            .collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

impl Capture {
    pub async fn start(page: &Page) -> Result<Self, DisplayError> {
        let mut events = page.cdp.watch(&page.session, EVENTS);
        page.send(
            "Network.enable",
            json!({
                "maxTotalBufferSize": 8_000_000,
                "maxResourceBufferSize": 1_000_000,
                "maxPostDataSize": 65_536,
            }),
        )
        .await?;
        let ring = Arc::new(Mutex::new(Ring::default()));
        let filled = Arc::downgrade(&ring);
        let task = tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                let Some(ring) = filled.upgrade() else { return };
                lock(&ring).note(&event);
            }
        });
        Ok(Self {
            ring,
            _task: Arc::new(Aborting(task)),
        })
    }

    pub async fn list(
        &self,
        page: &Page,
        filter: Option<&str>,
        id: Option<u32>,
    ) -> Result<String, DisplayError> {
        let (entries, kept) = {
            let ring = lock(&self.ring);
            (ring.matching(filter), ring.len())
        };
        if let Some(id) = id {
            let entry = entries
                .into_iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| {
                    DisplayError::InvalidAction(format!(
                        "there is no captured request #{id}; list them first"
                    ))
                })?;
            let body = body(page, &entry, DETAIL).await;
            return Ok(detail(&entry, body.as_deref()));
        }
        if entries.is_empty() {
            return Ok(match filter {
                Some(filter) => {
                    format!("no captured XHR or fetch requests match {filter:?} ({kept} kept)")
                }
                None => "no XHR or fetch requests captured on this tab yet".to_owned(),
            });
        }
        let shown = &entries[entries.len().saturating_sub(LISTED)..];
        let bodies =
            futures_util::future::join_all(shown.iter().map(|entry| body(page, entry, PREVIEW)))
                .await;
        let mut text = format!(
            "{} of {} captured requests, newest last (browser_network id for headers and the full body):",
            shown.len(),
            entries.len()
        );
        for (entry, body) in shown.iter().zip(bodies) {
            text.push('\n');
            text.push_str(&line(entry, body.as_deref()));
        }
        Ok(text)
    }
}

fn lock(ring: &Mutex<Ring>) -> MutexGuard<'_, Ring> {
    ring.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn body(page: &Page, entry: &Entry, limit: usize) -> Option<String> {
    if !entry.finished || !entry.mime.as_deref().is_some_and(is_text) {
        return None;
    }
    let body: Body = page
        .cdp
        .call(
            Some(&page.session),
            "Network.getResponseBody",
            json!({ "requestId": entry.request }),
        )
        .await
        .ok()?;
    if body.is_base64 {
        return None;
    }
    Some(cut(&redact_body(&body.body, entry.mime.as_deref()), limit))
}

fn line(entry: &Entry, body: Option<&str>) -> String {
    let mut text = format!("#{} {} {}", entry.id, entry.method, outcome(entry));
    if let Some(mime) = &entry.mime {
        let _ = write!(text, " {mime}");
    }
    if let Some(ms) = entry.ms {
        let _ = write!(text, " {ms} ms");
    }
    let _ = write!(text, " {}", entry.url);
    if let Some(post) = &entry.post {
        let _ = write!(text, "\n  sent: {}", cut(&flat(post), PREVIEW));
    }
    if let Some(body) = body {
        let _ = write!(text, "\n  got: {}", flat(body));
    }
    text
}

fn detail(entry: &Entry, body: Option<&str>) -> String {
    let mut text = format!(
        "#{} {} {} {}",
        entry.id,
        entry.method,
        outcome(entry),
        entry.url
    );
    if let Some(ms) = entry.ms {
        let _ = write!(text, "\ntook {ms} ms");
    }
    if let Some(size) = entry.size {
        let _ = write!(text, ", {size} bytes");
    }
    for (title, headers) in [
        ("request headers", &entry.request_headers),
        ("response headers", &entry.response_headers),
    ] {
        if headers.is_empty() {
            continue;
        }
        let _ = write!(text, "\n{title}:");
        for (name, value) in headers {
            let _ = write!(text, "\n  {name}: {value}");
        }
    }
    if let Some(post) = &entry.post {
        let _ = write!(text, "\nrequest body:\n{post}");
    }
    match body {
        Some(body) => {
            let _ = write!(text, "\nresponse body:\n{body}");
        }
        None if entry.finished => {
            text.push_str("\nresponse body: not text or no longer kept by the browser")
        }
        None => {}
    }
    text
}

fn outcome(entry: &Entry) -> String {
    match (&entry.failed, entry.status) {
        (Some(failed), _) => format!("failed ({failed})"),
        (None, Some(status)) => status.to_string(),
        (None, None) => "pending".to_owned(),
    }
}

fn elapsed(started: f64, ended: &Value) -> Option<u64> {
    ended
        .as_f64()
        .map(|ended| ((ended - started).max(0.0) * 1000.0).round() as u64)
}

fn header(headers: &Value, name: &str) -> Option<String> {
    headers.as_object()?.iter().find_map(|(key, value)| {
        key.eq_ignore_ascii_case(name)
            .then(|| value.as_str().map(str::to_owned))
            .flatten()
    })
}

pub fn redact_headers(headers: &Value) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = headers
        .as_object()
        .map(|headers| {
            headers
                .iter()
                .map(|(name, value)| {
                    let value = if is_secret(name) {
                        REDACTED.to_owned()
                    } else {
                        value
                            .as_str()
                            .map_or_else(|| value.to_string(), str::to_owned)
                    };
                    (name.to_lowercase(), cut(&value, 200))
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

pub fn redact_url(url: &str) -> String {
    let (address, fragment) = url
        .split_once('#')
        .map_or((url, None), |(address, fragment)| (address, Some(fragment)));
    let Some((path, query)) = address.split_once('?') else {
        return url.to_owned();
    };
    let mut out = format!("{path}?{}", redact_pairs(query));
    if let Some(fragment) = fragment {
        out.push('#');
        out.push_str(fragment);
    }
    out
}

fn redact_pairs(pairs: &str) -> String {
    pairs
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some((key, _)) if is_secret(&percent_decoded(key)) => format!("{key}={REDACTED}"),
            _ => pair.to_owned(),
        })
        .collect::<Vec<_>>()
        .join("&")
}

pub fn redact_body(body: &str, mime: Option<&str>) -> String {
    let mime = mime.unwrap_or_default().to_lowercase();
    if let Ok(mut value) = serde_json::from_str::<Value>(body)
        && (mime.contains("json") || body.trim_start().starts_with(['{', '[']))
    {
        redact_value(&mut value);
        return value.to_string();
    }
    if mime.contains("x-www-form-urlencoded") {
        return redact_pairs(body);
    }
    body.to_owned()
}

fn redact_value(value: &mut Value) {
    match value {
        Value::Object(map) => redact_map(map),
        Value::Array(items) => items.iter_mut().for_each(redact_value),
        Value::String(text) if text.trim_start().starts_with(['{', '[']) => {
            if let Ok(mut inner) = serde_json::from_str::<Value>(text) {
                redact_value(&mut inner);
                *text = inner.to_string();
            }
        }
        _ => {}
    }
}

fn redact_map(map: &mut Map<String, Value>) {
    for (key, value) in map.iter_mut() {
        if is_secret(key) && !value.is_object() && !value.is_array() {
            *value = Value::String(REDACTED.to_owned());
        } else {
            redact_value(value);
        }
    }
}

fn is_secret(key: &str) -> bool {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut previous_lower = false;
    for character in key.chars() {
        if !character.is_alphanumeric() {
            words.push(std::mem::take(&mut word));
            previous_lower = false;
            continue;
        }
        if character.is_uppercase() && previous_lower {
            words.push(std::mem::take(&mut word));
        }
        previous_lower = character.is_lowercase() || character.is_ascii_digit();
        word.extend(character.to_lowercase());
    }
    words.push(word);
    let joined: String = words.concat();
    words
        .iter()
        .any(|word| SECRET_WORDS.contains(&word.as_str()))
        || words
            .iter()
            .chain([&joined])
            .any(|word| SECRET_ENDINGS.iter().any(|ending| word.ends_with(ending)))
}

fn percent_decoded(text: &str) -> String {
    url::form_urlencoded::parse(format!("{text}=").as_bytes())
        .next()
        .map_or_else(|| text.to_owned(), |(key, _)| key.into_owned())
}

pub fn is_text(mime: &str) -> bool {
    let mime = mime.to_lowercase();
    mime.starts_with("text/")
        || [
            "json",
            "xml",
            "javascript",
            "graphql",
            "x-www-form-urlencoded",
        ]
        .iter()
        .any(|kind| mime.contains(kind))
}

fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn cut(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… ({} bytes in all)", &text[..end], text.len())
}

pub fn check(request: &PageRequest) -> Result<(String, u32), String> {
    let method = request.method.trim().to_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(format!("method must be one of {}", METHODS.join(", ")));
    }
    let url = url::Url::parse(&request.url)
        .map_err(|error| format!("{:?} is not an absolute address: {error}", request.url))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https addresses can be fetched".to_owned());
    }
    if request.body.is_some() && matches!(method.as_str(), "GET" | "HEAD") {
        return Err(format!("{method} requests cannot have a body"));
    }
    if request
        .body
        .as_ref()
        .is_some_and(|body| body.len() > MAX_BODY)
    {
        return Err(format!("the body is over {} KB", MAX_BODY / 1024));
    }
    if request.headers.len() > MAX_HEADERS {
        return Err(format!("give at most {MAX_HEADERS} headers"));
    }
    for (name, value) in &request.headers {
        let lower = name.to_lowercase();
        if name.is_empty()
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_|~".contains(&byte))
        {
            return Err(format!("{name:?} is not a header name"));
        }
        if value.contains(['\r', '\n']) {
            return Err(format!("header {name} has a line break"));
        }
        if REFUSED_HEADERS.contains(&lower.as_str())
            || lower.starts_with("sec-")
            || lower.starts_with("proxy-")
        {
            return Err(format!(
                "header {name} is set by the browser; cookies and the session are sent automatically"
            ));
        }
    }
    let timeout = request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if timeout == 0 || timeout > MAX_TIMEOUT_MS {
        return Err(format!("timeout_ms must be 1 to {MAX_TIMEOUT_MS}"));
    }
    Ok((method, timeout))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(method: &str, params: Value) -> Event {
        Event {
            session: Some("s".to_owned()),
            method: method.to_owned(),
            params,
        }
    }

    fn sent(id: &str, kind: &str, url: &str) -> Event {
        event(
            "Network.requestWillBeSent",
            json!({
                "requestId": id,
                "type": kind,
                "timestamp": 10.0,
                "request": {
                    "method": "POST",
                    "url": url,
                    "headers": { "Authorization": "Bearer abc", "Content-Type": "application/json", "X-Trace": "t1" },
                    "postData": "{\"query\":\"q\",\"variables\":{\"password\":\"hunter2\",\"first\":3}}",
                },
            }),
        )
    }

    #[test]
    fn only_xhr_and_fetch_are_kept_with_timing_status_and_redaction() {
        let mut ring = Ring::default();
        ring.note(&sent("1", "Image", "https://a.example/logo.png"));
        ring.note(&sent("2", "Fetch", "https://a.example/graphql"));
        ring.note(&event(
            "Network.responseReceived",
            json!({ "requestId": "2", "response": { "status": 200, "mimeType": "application/json", "headers": { "Set-Cookie": "sid=1", "Content-Type": "application/json" } } }),
        ));
        ring.note(&event(
            "Network.loadingFinished",
            json!({ "requestId": "2", "timestamp": 10.034, "encodedDataLength": 512.0 }),
        ));
        let entries = ring.matching(None);
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!(
            (entry.id, entry.status, entry.ms, entry.size, entry.finished),
            (1, Some(200), Some(34), Some(512), true)
        );
        assert_eq!(
            entry.request_headers,
            [
                ("authorization".to_owned(), REDACTED.to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
                ("x-trace".to_owned(), "t1".to_owned()),
            ]
        );
        assert_eq!(
            entry.response_headers[1],
            ("set-cookie".to_owned(), REDACTED.to_owned())
        );
        assert_eq!(
            entry.post.as_deref(),
            Some("{\"query\":\"q\",\"variables\":{\"first\":3,\"password\":\"[redacted]\"}}")
        );
        assert_eq!(
            line(entry, Some("{\"ok\":true}")),
            "#1 POST 200 application/json 34 ms https://a.example/graphql\n  sent: {\"query\":\"q\",\"variables\":{\"first\":3,\"password\":\"[redacted]\"}}\n  got: {\"ok\":true}"
        );
    }

    #[test]
    fn the_ring_keeps_the_newest_requests_and_filters_them() {
        let mut ring = Ring::default();
        for index in 0..KEPT + 5 {
            ring.note(&sent(
                &index.to_string(),
                "XHR",
                &format!("https://a.example/api/{index}"),
            ));
        }
        ring.note(&event(
            "Network.loadingFailed",
            json!({ "requestId": "54", "errorText": "net::ERR_FAILED", "timestamp": 10.5 }),
        ));
        assert_eq!(ring.len(), KEPT);
        let all = ring.matching(None);
        assert_eq!((all[0].id, all[KEPT - 1].id), (6, 55));
        assert_eq!(outcome(&all[KEPT - 1]), "failed (net::ERR_FAILED)");
        assert_eq!(
            ring.matching(Some("API/7"))
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [8]
        );
        assert_eq!(ring.matching(Some("post")).len(), KEPT);
    }

    #[test]
    fn secrets_are_redacted_in_json_and_forms_but_not_lookalikes() {
        assert!(
            is_secret("accessToken")
                && is_secret("new_password")
                && is_secret("X-OTP")
                && is_secret("pin")
        );
        assert!(
            is_secret("csrftoken")
                && is_secret("api_key")
                && is_secret("cookie")
                && is_secret("clientSecret")
        );
        assert!(
            !is_secret("footprint")
                && !is_secret("spinner")
                && !is_secret("passenger_count")
                && !is_secret("tokenizer_model")
        );
        assert_eq!(
            redact_body(
                "user=ada&pass%77ord=x&password=hunter2&keep=1",
                Some("application/x-www-form-urlencoded")
            ),
            "user=ada&pass%77ord=[redacted]&password=[redacted]&keep=1"
        );
        assert_eq!(
            redact_body("[{\"token\":\"t\",\"n\":[1]}]", None),
            "[{\"n\":[1],\"token\":\"[redacted]\"}]"
        );
        assert_eq!(
            redact_body("plain text token=abc", Some("text/plain")),
            "plain text token=abc"
        );
        assert_eq!(
            redact_body(r#"{"body":"{\"password\":\"hunter2\",\"q\":1}"}"#, None),
            r#"{"body":"{\"password\":\"[redacted]\",\"q\":1}"}"#
        );
    }

    #[test]
    fn secret_headers_and_query_parameters_are_redacted() {
        let headers = redact_headers(
            &json!({ "X-Api-Key": "k", "X-CSRF-Token": "c", "x-amz-security-token": "a", "Accept": "*/*" }),
        );
        assert_eq!(
            headers,
            [
                ("accept".to_owned(), "*/*".to_owned()),
                ("x-amz-security-token".to_owned(), REDACTED.to_owned()),
                ("x-api-key".to_owned(), REDACTED.to_owned()),
                ("x-csrf-token".to_owned(), REDACTED.to_owned()),
            ]
        );
        assert_eq!(
            redact_url("https://a.example/cb?code=1&access_token=abc&page=2#top"),
            "https://a.example/cb?code=1&access_token=[redacted]&page=2#top"
        );
        assert_eq!(
            redact_url("https://a.example/plain"),
            "https://a.example/plain"
        );
    }

    #[test]
    fn page_requests_are_bounded() {
        let request = |method: &str, body: Option<&str>, headers: &[(&str, &str)]| PageRequest {
            method: method.to_owned(),
            url: "https://a.example/api".to_owned(),
            headers: headers
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect(),
            body: body.map(str::to_owned),
            timeout_ms: None,
        };
        assert_eq!(
            check(&request(
                "post",
                Some("{}"),
                &[("Content-Type", "application/json")]
            )),
            Ok(("POST".to_owned(), DEFAULT_TIMEOUT_MS))
        );
        assert!(
            check(&request("TRACE", None, &[]))
                .unwrap_err()
                .contains("method must be")
        );
        assert!(
            check(&request("GET", Some("x"), &[]))
                .unwrap_err()
                .contains("cannot have a body")
        );
        assert!(
            check(&request("POST", Some(&"x".repeat(MAX_BODY + 1)), &[]))
                .unwrap_err()
                .contains("over 64 KB")
        );
        assert!(
            check(&request("GET", None, &[("Cookie", "a=1")]))
                .unwrap_err()
                .contains("set by the browser")
        );
        assert!(
            check(&request("GET", None, &[("X-A", "1\r\nHost: b")]))
                .unwrap_err()
                .contains("line break")
        );
        let mut slow = request("GET", None, &[]);
        slow.timeout_ms = Some(MAX_TIMEOUT_MS + 1);
        assert!(check(&slow).unwrap_err().contains("timeout_ms"));
        let mut local = request("GET", None, &[]);
        local.url = "file:///etc/passwd".to_owned();
        assert!(check(&local).unwrap_err().contains("only http and https"));
        local.url = "/api/me".to_owned();
        assert!(
            check(&local)
                .unwrap_err()
                .contains("not an absolute address")
        );
    }

    #[test]
    fn long_text_is_cut_on_a_character_boundary() {
        assert_eq!(cut("héllo", 2), "h… (6 bytes in all)");
        assert_eq!(cut("short", 10), "short");
        assert!(is_text("application/graphql-response+json") && !is_text("image/png"));
    }
}
