use std::fmt::Write as _;
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::driver::AxSnapshot;
use crate::frame::Frame;
use crate::geometry::{CoordinateSpace, Mapper};
use crate::protocol::{Mode, ModelReply, ReplyError, ocr_token, parse_reply};

pub const DEFAULT_BASE_URL: &str = "https://api.cerebras.ai/v1";
pub const DEFAULT_MODEL: &str = "qwen-3.8-27b";
pub const ESCALATION_MODEL: &str = "inkling-2-small";
pub const MODELS: &[&str] = &["qwen-3.8-27b", "gpt-oss-120b", "inkling-2-small"];
pub const STEP_LIMIT: u32 = 12;
const MAX_ELEMENTS: usize = 150;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CerebrasConfig {
    pub base_url: String,
    pub model: String,
    pub escalation_model: Option<String>,
    pub max_tokens: u32,
    pub timeout_ms: u64,
    pub reasoning: ReasoningEffort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasoningEffort {
    None,
    Low,
    Medium,
    #[default]
    High,
}

const REASONING_TOKENS: u32 = 8_192;

impl CerebrasConfig {
    fn completion_tokens(&self) -> u32 {
        match self.reasoning {
            ReasoningEffort::None => self.max_tokens,
            _ => self.max_tokens + REASONING_TOKENS,
        }
    }
}

impl Default for CerebrasConfig {
    fn default() -> Self {
        Self {
            base_url: DEFAULT_BASE_URL.to_owned(),
            model: DEFAULT_MODEL.to_owned(),
            escalation_model: Some(ESCALATION_MODEL.to_owned()),
            max_tokens: 512,
            timeout_ms: 20_000,
            reasoning: ReasoningEffort::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PlanRequest {
    pub goal: String,
    pub finalized: bool,
    pub mode: Mode,
    pub frame: Option<Frame>,
    pub snapshot: AxSnapshot,
    pub mapper: Mapper,
    pub history: Vec<String>,
    pub previous: Vec<Frame>,
    pub instructions: String,
    pub escalate: bool,
    pub images: bool,
    pub step: u32,
    pub failure: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PlanOutcome {
    pub reply: ModelReply,
    pub model: String,
    pub server_ms: Option<f64>,
    pub wall_ms: f64,
    pub completion_tokens: u32,
    pub tokens_per_sec: Option<f64>,
    pub reasoning: Option<String>,
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum PlannerError {
    #[error("Cerebras answered {status}: {body}")]
    Http { status: u16, body: String },
    #[error("Cerebras request failed: {0}")]
    Transport(String),
    #[error(transparent)]
    Reply(#[from] ReplyError),
    #[error("Cerebras answer has no message")]
    NoMessage,
    #[error("{0}")]
    Local(String),
}

#[async_trait::async_trait]
pub trait Planner: Send + Sync + 'static {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError>;

    fn speculative(&self) -> bool {
        true
    }

    fn step_limit(&self) -> u32 {
        STEP_LIMIT
    }

    fn reads_ahead(&self) -> bool {
        false
    }

    fn sees_pixels(&self) -> bool {
        true
    }

    async fn prepare(&self, snapshot: &AxSnapshot) {
        let _ = snapshot;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyProbe {
    pub ok: bool,
    pub model: String,
    pub server_ms: Option<f64>,
    pub wall_ms: f64,
    pub available_models: Vec<String>,
    pub error: Option<String>,
}

const NO_SCREENSHOT: &str = "\nNo screenshot this step: decide from the frontmost app, window, URL and element list. If you need to see the screen (a video playing, an image, something not in the list), reply {\"look\": true} with no actions and you will get a screenshot next.";

const TEXT_ONLY: &str = "\nThis model cannot see images: there is no screenshot. Decide only from the frontmost app, the element list and the session; use keyboard shortcuts, menus and URLs, and describe click targets by the text in the element list.";

#[derive(Clone)]
pub struct CerebrasClient {
    http: reqwest::Client,
    config: CerebrasConfig,
    key: String,
    available: Arc<RwLock<Vec<String>>>,
    text_only: Arc<RwLock<Vec<String>>>,
}

impl std::fmt::Debug for CerebrasClient {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("CerebrasClient")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl CerebrasClient {
    pub fn new(config: CerebrasConfig, key: String) -> Result<Self, PlannerError> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .tcp_nodelay(true)
            .tcp_keepalive(Duration::from_secs(30))
            .pool_idle_timeout(Duration::from_secs(120))
            .pool_max_idle_per_host(4)
            .http2_keep_alive_interval(Duration::from_secs(20))
            .http2_keep_alive_while_idle(true)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_millis(config.timeout_ms))
            .user_agent(concat!("mango-live-control/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| PlannerError::Transport(error.to_string()))?;
        Ok(Self {
            http,
            config,
            key,
            available: Arc::default(),
            text_only: Arc::default(),
        })
    }

    pub fn model_for(&self, escalate: bool) -> &str {
        match &self.config.escalation_model {
            Some(model)
                if escalate
                    && self
                        .available
                        .read()
                        .unwrap_or_else(PoisonError::into_inner)
                        .contains(model) =>
            {
                model
            }
            _ => &self.config.model,
        }
    }

    pub fn config(&self) -> &CerebrasConfig {
        &self.config
    }

    pub async fn models(&self) -> Result<Vec<String>, PlannerError> {
        let response = self
            .http
            .get(format!("{}/models", self.config.base_url))
            .bearer_auth(&self.key)
            .send()
            .await
            .map_err(transport)?;
        let value = checked(response).await?;
        let models: Vec<String> = value["data"]
            .as_array()
            .map(|models| {
                models
                    .iter()
                    .filter_map(|model| model["id"].as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        models.clone_into(
            &mut self
                .available
                .write()
                .unwrap_or_else(PoisonError::into_inner),
        );
        Ok(models)
    }

    pub async fn probe(&self) -> LatencyProbe {
        let mut probe = LatencyProbe {
            ok: false,
            model: self.config.model.clone(),
            server_ms: None,
            wall_ms: 0.0,
            available_models: Vec::new(),
            error: None,
        };
        let outcome = async {
            probe.available_models = self.models().await?;
            let body = json!({
                "model": self.config.model,
                "reasoning_effort": ReasoningEffort::None,
                "max_completion_tokens": 8,
                "temperature": 0,
                "messages": [{"role": "user", "content": "Reply with the word ok."}],
            });
            let mut last = (None, 0.0);
            for _ in 0..2 {
                let started = Instant::now();
                let value = self.chat(&body).await?;
                last = (server_ms(&value), elapsed_ms(started));
            }
            Ok::<_, PlannerError>(last)
        }
        .await;
        match outcome {
            Ok((server, wall)) => {
                probe.ok = true;
                probe.server_ms = server;
                probe.wall_ms = wall;
            }
            Err(error) => probe.error = Some(error.to_string()),
        }
        probe
    }

    async fn chat(&self, body: &Value) -> Result<Value, PlannerError> {
        let response = self
            .http
            .post(format!("{}/chat/completions", self.config.base_url))
            .bearer_auth(&self.key)
            .json(body)
            .send()
            .await
            .map_err(transport)?;
        checked(response).await
    }
}

#[async_trait::async_trait]
impl Planner for CerebrasClient {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        let model = self.model_for(request.escalate).to_owned();
        let started = Instant::now();
        let mut images = !self
            .text_only
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(&model);
        let value = match self
            .chat(&request_body(&self.config, &model, request, images))
            .await
        {
            Err(PlannerError::Http { status: 400, body })
                if images && body.contains("image_url") =>
            {
                self.text_only
                    .write()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(model.clone());
                images = false;
                self.chat(&request_body(&self.config, &model, request, images))
                    .await?
            }
            other => other?,
        };
        let mut outcome = match outcome(&value, elapsed_ms(started)) {
            Err(PlannerError::NoMessage) if self.config.reasoning != ReasoningEffort::None => {
                let quick = CerebrasConfig {
                    reasoning: ReasoningEffort::None,
                    ..self.config.clone()
                };
                let value = self
                    .chat(&request_body(&quick, &model, request, images))
                    .await?;
                outcome(&value, elapsed_ms(started))?
            }
            other => other?,
        };
        outcome.model = model;
        Ok(outcome)
    }
}

fn transport(error: reqwest::Error) -> PlannerError {
    PlannerError::Transport(error.without_url().to_string())
}

async fn checked(response: reqwest::Response) -> Result<Value, PlannerError> {
    let status = response.status();
    let text = response.text().await.map_err(transport)?;
    if !status.is_success() {
        return Err(PlannerError::Http {
            status: status.as_u16(),
            body: text.chars().take(300).collect(),
        });
    }
    serde_json::from_str(&text).map_err(|error| PlannerError::Transport(error.to_string()))
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

fn server_ms(value: &Value) -> Option<f64> {
    value["time_info"]["total_time"]
        .as_f64()
        .map(|seconds| seconds * 1000.0)
}

pub fn outcome(value: &Value, wall_ms: f64) -> Result<PlanOutcome, PlannerError> {
    let content = value["choices"][0]["message"]["content"]
        .as_str()
        .ok_or(PlannerError::NoMessage)?;
    let completion_tokens = value["usage"]["completion_tokens"]
        .as_u64()
        .and_then(|tokens| u32::try_from(tokens).ok())
        .unwrap_or(0);
    let tokens_per_sec = value["time_info"]["completion_time"]
        .as_f64()
        .filter(|seconds| *seconds > 0.0)
        .map(|seconds| f64::from(completion_tokens) / seconds);
    Ok(PlanOutcome {
        reply: parse_reply(content)?,
        model: value["model"].as_str().unwrap_or_default().to_owned(),
        server_ms: server_ms(value),
        wall_ms,
        completion_tokens,
        tokens_per_sec,
        reasoning: value["choices"][0]["message"]["reasoning"]
            .as_str()
            .map(str::trim)
            .filter(|reasoning| !reasoning.is_empty())
            .map(str::to_owned),
    })
}

pub fn system_prompt(mode: Mode, mapper: &Mapper, instructions: &str) -> String {
    let coordinates = match mapper.space {
        CoordinateSpace::Normalized => {
            "x and y are normalized to 0..1000 over the screen (0,0 top left, 1000,1000 bottom right).".to_owned()
        }
        CoordinateSpace::FramePixels => format!(
            "x and y are pixels of the {}x{} screenshot (0,0 top left).",
            mapper.frame_width, mapper.frame_height
        ),
    };
    let mode_rule = match mode {
        Mode::Act => {
            "Mode ACT: operate the computer to reach the goal. Show what you do with short annotations when it helps the user follow."
        }
        Mode::Guide => {
            "Mode GUIDE: never click, type, press keys, open apps or use menus. Teach the user: point at the next control with annotate (circle, box, arrow, callout or note with a short label) and explain with speak, one step at a time."
        }
    };
    let mut prompt = format!(
        "You are Mango Live Control, a fast computer-use agent working on the user's own desktop.\n\
{mode_rule}\n\
Reply with one JSON object only: {{\"say\": what you tell the user, \"actions\": [ ... ]}}. Batch every action you can predict before the screen changes (up to 6).\n\
Actions:\n\
- {{\"type\":\"click\",\"element\":id}} or {{\"type\":\"click\",\"x\":..,\"y\":..}}, optional \"button\":\"left|right|middle\", \"count\":2 for double click\n\
- {{\"type\":\"move\",...target}} {{\"type\":\"scroll\",...target,\"dx\":0,\"dy\":5}} {{\"type\":\"drag\",\"from_x\":..,\"from_y\":..,\"to_x\":..,\"to_y\":..}}\n\
- {{\"type\":\"type\",\"text\":\"...\",\"element\":id}} sets the text of the given field or types into the focused one\n\
- {{\"type\":\"hotkey\",\"keys\":[\"cmd\",\"l\"]}} {{\"type\":\"menu\",\"path\":[\"File\",\"New Window\"]}} {{\"type\":\"open_app\",\"name\":\"Mail\"}} {{\"type\":\"open_url\",\"url\":\"https://...\"}} {{\"type\":\"wait\",\"ms\":300}}\n\
- {{\"type\":\"annotate\",\"kind\":\"box|circle|arrow|callout|note|scoreboard\",\"element\":id or x/y,\"w\":..,\"h\":..,\"label\":\"...\",\"text_color\":\"#fff\",\"background\":\"#111\"}} {{\"type\":\"clear_annotations\"}}\n\
- {{\"type\":\"speak\",\"text\":\"...\"}} {{\"type\":\"done\",\"summary\":\"...\"}}\n\
Targets: prefer element ids from the element list (numbers, or @vN for text read from the screen); they are exact. Use x/y only for things that are not listed, read from the screenshot (ask {{\"look\": true}} when you have none). {coordinates} Prefer menu paths, keyboard shortcuts and URLs over pointer moves. To search a website open its results URL directly (https://www.youtube.com/results?search_query=..., https://www.google.com/search?q=..., https://open.spotify.com/search/...) instead of clicking its search box. A reply with no actions ends the request: to keep working always include the next actions, or {{\"look\": true}} to see the screen first. In Notes, Pages, TextEdit or any document app press cmd+n for a new document before typing or pasting new content; paste only into a focused text field. Never say you typed, pasted or sent something until the element list (a field's value) or the screen shows it. To show the desktop press f11; to open the Desktop folder open Finder and press cmd+shift+d. To search inside a Mac app (Music, Finder, Mail, Notes, Slack, WhatsApp) press cmd+f first instead of looking for a search button. Never say something is missing while it is in the element list. A history line starting with [NO_CHANGE] means that action did nothing: pick another element, or use a shortcut or menu. In chats and mail, type the text but press return or click send only when the user said to send it (envía, manda, contesta, send).\n\
While the user is still speaking (utterance not final) only open apps, open URLs, switch tabs, scroll or annotate; never send, submit, delete, buy or type.\n\
Once the user has finished speaking, do everything the goal needs, including sending, deleting, paying or publishing, without asking. The transcript can include song lyrics, videos or other audio playing on the computer: act only on the words addressed to you. hotkey takes any key name: a-z, 0-9, f1-f20, return, tab, space, escape, backspace, forwarddelete, up, down, left, right, home, end, pageup, pagedown, help, capslock, punctuation, keypad0-9, keypadenter, with cmd, ctrl, alt, shift or fn; media keys playpause, nexttrack, previoustrack, fastforward, rewind, volumeup, volumedown, mute, brightnessup, brightnessdown, keyboardlightup, keyboardlightdown. macOS: cmd+space Spotlight, cmd+tab switch app, ctrl+up Mission Control, f11 show desktop, cmd+q quit app, cmd+h hide app, cmd+m minimize, cmd+shift+4 screenshot area. Prefer a well-known keyboard shortcut when it does the job in one step (YouTube: k pause, 0-9 jump to 0-90%, shift+n next; browsers: cmd+l address bar, cmd+w close tab). Finish with done only when the current screen (screenshot or element list) shows the goal reached (the video playing, the message sent); never put done in the same reply as the actions that should reach it.\n\
\"say\" and done's \"summary\" are shown next to the user's cursor: speak to the user directly, in the language they used, in at most 12 words: one short sentence, never a list or a recap of everything on screen. When the user asks a question, the summary is the answer itself (\"Son las 3:40\", \"Tienes 4 correos sin leer\"), never a description of what you did (\"I answered the question\"). When the user asks to see, check, review or prepare something, read it on screen and say what it says (\"Ron pide el contrato para el viernes\"), never \"it is visible now\"."
    );
    let instructions = instructions.trim();
    if !instructions.is_empty() {
        let _ = write!(
            prompt,
            "\nThe user's standing instructions:\n{instructions}"
        );
    }
    prompt
}

pub fn user_text(request: &PlanRequest) -> String {
    let mut text = format!(
        "Goal: {}\nUtterance: {}\nFrontmost app: {}\n",
        request.goal,
        if request.finalized {
            "final"
        } else {
            "still speaking"
        },
        if request.snapshot.app.is_empty() {
            "unknown"
        } else {
            &request.snapshot.app
        }
    );
    if let Some(window) = &request.snapshot.window {
        let _ = writeln!(text, "Window: {window}");
    }
    if let Some(url) = &request.snapshot.url {
        let _ = writeln!(text, "URL: {url}");
    }
    if !request.history.is_empty() {
        text.push_str("Session so far, oldest first (what the user said and what you did):\n");
        for line in &request.history {
            let _ = writeln!(text, "- {}", line.chars().take(240).collect::<String>());
        }
    }
    if !request.previous.is_empty() {
        let _ = writeln!(
            text,
            "The first {} image(s) are earlier moments, cropped to what changed since; the last image is the screen now, captured after every action in the session had run and the screen settled. If it shows no change after a click, the click did not work: try another target instead of repeating it.",
            request.previous.len()
        );
    }
    if !request.snapshot.elements.is_empty() {
        text.push_str("Elements (id role \"label\" = \"value\" [x,y,w,h]):\n");
        for element in request
            .snapshot
            .elements
            .iter()
            .filter(|element| element.enabled)
            .take(MAX_ELEMENTS)
        {
            let rect = request.mapper.rect_from_screen(element.rect);
            let id = ocr_token(element.id).unwrap_or_else(|| element.id.to_string());
            let _ = writeln!(
                text,
                "{id} {} \"{}\"{}{}{} [{},{},{},{}]",
                element.role.trim_start_matches("AX"),
                element.label.chars().take(60).collect::<String>(),
                element
                    .value
                    .as_deref()
                    .filter(|value| !value.is_empty())
                    .map(|value| format!(" = \"{}\"", value.chars().take(60).collect::<String>()))
                    .unwrap_or_default(),
                if element.secure { " secure" } else { "" },
                if element.focused { " focused" } else { "" },
                rect.x,
                rect.y,
                rect.w,
                rect.h
            );
        }
    }
    text
}

fn image(frame: &Frame) -> Value {
    let data = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
    json!({"type": "image_url", "image_url": {"url": format!("data:image/jpeg;base64,{data}")}})
}

pub fn request_body(
    config: &CerebrasConfig,
    model: &str,
    request: &PlanRequest,
    images: bool,
) -> Value {
    let content = if images && request.images {
        let mut content = vec![json!({"type": "text", "text": user_text(request)})];
        content.extend(request.previous.iter().map(image));
        content.extend(request.frame.iter().map(image));
        Value::Array(content)
    } else {
        Value::String(format!(
            "{}{}",
            user_text(request),
            if images { NO_SCREENSHOT } else { TEXT_ONLY }
        ))
    };
    json!({
        "model": model,
        "reasoning_effort": config.reasoning,
        "temperature": 0,
        "max_completion_tokens": config.completion_tokens(),
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt(request.mode, &request.mapper, &request.instructions)},
            {"role": "user", "content": content}
        ]
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EscalationPolicy {
    pub adaptive: bool,
    unchanged: u8,
    escalated: bool,
}

impl EscalationPolicy {
    pub fn new(adaptive: bool) -> Self {
        Self {
            adaptive,
            unchanged: 0,
            escalated: false,
        }
    }

    pub fn next_turn(&mut self, frame_changed: bool, errored: bool) -> bool {
        if !self.adaptive {
            return false;
        }
        if self.escalated {
            self.escalated = false;
            self.unchanged = 0;
            return false;
        }
        self.unchanged = if frame_changed {
            0
        } else {
            self.unchanged.saturating_add(1)
        };
        if errored || self.unchanged >= 2 {
            self.escalated = true;
            self.unchanged = 0;
            return true;
        }
        false
    }

    pub fn reset(&mut self) {
        self.unchanged = 0;
        self.escalated = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::AxElement;
    use crate::geometry::{CoordinateSpace, DisplayGeometry, Rect};
    use crate::protocol::OCR_BASE;

    fn request(escalate: bool) -> PlanRequest {
        let display = DisplayGeometry {
            id: 1,
            origin_x: 0.0,
            origin_y: 0.0,
            width: 1512.0,
            height: 982.0,
            scale: 2.0,
        };
        let element = |id: u32, role: &str, label: &str, secure: bool| AxElement {
            id,
            role: role.into(),
            label: label.into(),
            value: None,
            rect: Rect {
                x: 756.0,
                y: 491.0,
                w: 151.2,
                h: 49.1,
            },
            secure,
            enabled: true,
            focused: false,
            selected: false,
        };
        PlanRequest {
            goal: "entra a mi correo".into(),
            finalized: false,
            mode: Mode::Act,
            frame: Some(Frame::solid(1, 1280, 831, [10, 20, 30])),
            snapshot: AxSnapshot {
                token: "s7".into(),
                app: "Safari".into(),
                window_id: Some(3),
                window: Some("Inbox - Gmail".into()),
                url: Some("https://mail.google.com/".into()),
                elements: vec![
                    element(4, "AXSecureTextField", "Password", true),
                    element(OCR_BASE + 2, "OCRText", "Prioridades", false),
                ],
            },
            mapper: Mapper {
                display,
                frame_width: 1280,
                frame_height: 831,
                space: CoordinateSpace::Normalized,
            },
            history: vec!["open_url https://mail.google.com".into()],
            previous: vec![Frame::solid(0, 320, 200, [200, 20, 30])],
            instructions: "Use Apple Mail for email.".into(),
            escalate,
            images: true,
            step: 1,
            failure: None,
        }
    }

    #[test]
    fn body_uses_the_reasoning_effort_and_sends_the_frame_window() {
        let body = request_body(
            &CerebrasConfig::default(),
            DEFAULT_MODEL,
            &request(false),
            true,
        );
        assert_eq!(body["model"], "qwen-3.8-27b");
        assert_eq!(body["reasoning_effort"], "high");
        assert_eq!(body["max_completion_tokens"], 512 + REASONING_TOKENS);
        let quick = CerebrasConfig {
            reasoning: ReasoningEffort::None,
            ..CerebrasConfig::default()
        };
        let body = request_body(&quick, DEFAULT_MODEL, &request(false), true);
        assert_eq!(body["reasoning_effort"], "none");
        assert_eq!(body["max_completion_tokens"], 512);
        assert_eq!(body["response_format"]["type"], "json_object");
        let content = body["messages"][1]["content"].as_array().unwrap();
        assert_eq!(content.len(), 3);
        assert!(
            content[2]["image_url"]["url"]
                .as_str()
                .unwrap()
                .starts_with("data:image/jpeg;base64,/9j/")
        );
        let text = content[0]["text"].as_str().unwrap();
        assert!(text.contains("Utterance: still speaking"));
        assert!(text.contains("4 SecureTextField \"Password\" secure [500,500,100,50]"));
        assert!(text.contains("@v2 OCRText \"Prioridades\""));
        assert!(text.contains("The first 1 image(s) are earlier moments"));
        assert!(text.contains("Window: Inbox - Gmail\nURL: https://mail.google.com/\n"));
        assert!(text.contains(
            "Session so far, oldest first (what the user said and what you did):\n- open_url https://mail.google.com"
        ));
        let system = body["messages"][0]["content"].as_str().unwrap();
        assert!(system.ends_with("The user's standing instructions:\nUse Apple Mail for email."));
    }

    #[test]
    fn escalation_uses_inkling_only_when_the_account_has_it() {
        let client = CerebrasClient::new(CerebrasConfig::default(), "csk".into()).unwrap();
        assert_eq!(client.model_for(true), DEFAULT_MODEL);
        *client.available.write().unwrap() = vec![DEFAULT_MODEL.into(), ESCALATION_MODEL.into()];
        assert_eq!(client.model_for(true), ESCALATION_MODEL);
        assert_eq!(client.model_for(false), DEFAULT_MODEL);
        let body = request_body(
            client.config(),
            client.model_for(true),
            &request(true),
            true,
        );
        assert_eq!(body["model"], ESCALATION_MODEL);
        assert_eq!(body["reasoning_effort"], "high");
    }

    #[test]
    fn guide_prompt_forbids_input() {
        let prompt = system_prompt(Mode::Guide, &request(false).mapper, "");
        assert!(prompt.contains("never click, type, press keys"));
        assert!(prompt.contains("normalized to 0..1000"));
        assert!(!prompt.contains("standing instructions"));
    }

    #[test]
    fn outcome_reads_cerebras_timing() {
        let value = json!({
            "model": "qwen-3.8-27b",
            "choices": [{"message": {"content": "{\"actions\":[{\"type\":\"click\",\"element\":3}]}"}}],
            "usage": {"completion_tokens": 27},
            "time_info": {"total_time": 0.0326, "completion_time": 0.0169}
        });
        let outcome = outcome(&value, 241.0).unwrap();
        assert_eq!(outcome.reply.actions.len(), 1);
        assert_eq!(outcome.model, "qwen-3.8-27b");
        assert!((outcome.server_ms.unwrap() - 32.6).abs() < 1e-9);
        assert!((outcome.tokens_per_sec.unwrap() - 27.0 / 0.0169).abs() < 1e-6);
        assert_eq!(outcome.completion_tokens, 27);
    }

    #[test]
    fn escalation_lasts_one_turn_after_a_stall_or_error() {
        let mut policy = EscalationPolicy::new(true);
        assert!(!policy.next_turn(true, false));
        assert!(!policy.next_turn(false, false));
        assert!(policy.next_turn(false, false));
        assert!(!policy.next_turn(false, false));
        assert!(!policy.next_turn(true, false));
        assert!(policy.next_turn(true, true));
        assert!(!policy.next_turn(true, false));
        let mut off = EscalationPolicy::new(false);
        assert!(!off.next_turn(false, true));
    }

    #[test]
    fn debug_never_prints_the_key() {
        let client = CerebrasClient::new(CerebrasConfig::default(), "csk-secret".into()).unwrap();
        assert!(!format!("{client:?}").contains("csk-secret"));
    }
}
