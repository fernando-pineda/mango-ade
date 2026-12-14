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
const MAX_ELEMENTS: usize = 150;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CerebrasConfig {
    pub base_url: String,
    pub model: String,
    pub escalation_model: Option<String>,
    pub max_tokens: u32,
    pub timeout_ms: u64,
}

impl Default for CerebrasConfig {
    fn default() -> Self {
        Self {
            base_url: DEFAULT_BASE_URL.to_owned(),
            model: DEFAULT_MODEL.to_owned(),
            escalation_model: Some(ESCALATION_MODEL.to_owned()),
            max_tokens: 512,
            timeout_ms: 20_000,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PlanRequest {
    pub goal: String,
    pub finalized: bool,
    pub mode: Mode,
    pub frame: Frame,
    pub snapshot: AxSnapshot,
    pub mapper: Mapper,
    pub history: Vec<String>,
    pub previous: Vec<Frame>,
    pub instructions: String,
    pub escalate: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PlanOutcome {
    pub reply: ModelReply,
    pub model: String,
    pub server_ms: Option<f64>,
    pub wall_ms: f64,
    pub completion_tokens: u32,
    pub tokens_per_sec: Option<f64>,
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
}

#[async_trait::async_trait]
pub trait Planner: Send + Sync + 'static {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError>;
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

#[derive(Clone)]
pub struct CerebrasClient {
    http: reqwest::Client,
    config: CerebrasConfig,
    key: String,
    available: Arc<RwLock<Vec<String>>>,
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
                "disable_reasoning": true,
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
        let body = request_body(&self.config, &model, request);
        let started = Instant::now();
        let value = self.chat(&body).await?;
        let mut outcome = outcome(&value, elapsed_ms(started))?;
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
    })
}

pub fn system_prompt(
    mode: Mode,
    space: CoordinateSpace,
    frame: &Frame,
    instructions: &str,
) -> String {
    let coordinates = match space {
        CoordinateSpace::Normalized => {
            "x and y are normalized to 0..1000 over the screenshot (0,0 top left, 1000,1000 bottom right).".to_owned()
        }
        CoordinateSpace::FramePixels => format!(
            "x and y are pixels of the {}x{} screenshot (0,0 top left).",
            frame.width, frame.height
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
Reply with one JSON object only: {{\"say\": short status for the user, \"actions\": [ ... ]}}. Batch every action you can predict before the screen changes (up to 6).\n\
Actions:\n\
- {{\"type\":\"click\",\"element\":id}} or {{\"type\":\"click\",\"x\":..,\"y\":..}}, optional \"button\":\"left|right|middle\", \"count\":2 for double click\n\
- {{\"type\":\"move\",...target}} {{\"type\":\"scroll\",...target,\"dx\":0,\"dy\":5}} {{\"type\":\"drag\",\"from_x\":..,\"from_y\":..,\"to_x\":..,\"to_y\":..}}\n\
- {{\"type\":\"type\",\"text\":\"...\",\"element\":id}} sets the text of the given field or types into the focused one\n\
- {{\"type\":\"hotkey\",\"keys\":[\"cmd\",\"l\"]}} {{\"type\":\"menu\",\"path\":[\"File\",\"New Window\"]}} {{\"type\":\"open_app\",\"name\":\"Mail\"}} {{\"type\":\"open_url\",\"url\":\"https://...\"}} {{\"type\":\"wait\",\"ms\":300}}\n\
- {{\"type\":\"annotate\",\"kind\":\"box|circle|arrow|callout|note|scoreboard\",\"element\":id or x/y,\"w\":..,\"h\":..,\"label\":\"...\",\"text_color\":\"#fff\",\"background\":\"#111\"}} {{\"type\":\"clear_annotations\"}}\n\
- {{\"type\":\"speak\",\"text\":\"...\"}} {{\"type\":\"ask_confirmation\",\"reason\":\"...\",\"pending_actions\":[...]}} {{\"type\":\"done\",\"summary\":\"...\"}}\n\
Targets: prefer element ids from the element list (numbers, or @vN for text read from the screen); they are exact. Prefer menu paths, keyboard shortcuts and URLs over pointer moves. Use x/y only for things that are not listed. {coordinates}\n\
While the user is still speaking (utterance not final) only open apps, open URLs, switch tabs, scroll or annotate; never send, submit, delete, buy or type.\n\
Ask for confirmation before anything irreversible (sending, deleting, paying, publishing). Finish with done when the goal is reached."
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
    if !request.history.is_empty() {
        text.push_str("Done so far:\n");
        for line in request.history.iter().rev().take(8).rev() {
            let _ = writeln!(text, "- {line}");
        }
    }
    if !request.previous.is_empty() {
        let _ = writeln!(
            text,
            "The first {} image(s) are earlier moments, cropped to what changed since; the last image is the screen now.",
            request.previous.len()
        );
    }
    if !request.snapshot.elements.is_empty() {
        text.push_str("Elements (id role \"label\" [x,y,w,h]):\n");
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
                "{id} {} \"{}\"{}{} [{},{},{},{}]",
                element.role.trim_start_matches("AX"),
                element.label.chars().take(60).collect::<String>(),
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

pub fn request_body(config: &CerebrasConfig, model: &str, request: &PlanRequest) -> Value {
    let mut content = vec![json!({"type": "text", "text": user_text(request)})];
    content.extend(request.previous.iter().map(image));
    content.push(image(&request.frame));
    json!({
        "model": model,
        "disable_reasoning": true,
        "temperature": 0,
        "max_completion_tokens": config.max_tokens,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt(request.mode, request.mapper.space, &request.frame, &request.instructions)},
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
    use crate::geometry::{DisplayGeometry, Rect};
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
        };
        PlanRequest {
            goal: "entra a mi correo".into(),
            finalized: false,
            mode: Mode::Act,
            frame: Frame::solid(1, 1280, 831, [10, 20, 30]),
            snapshot: AxSnapshot {
                token: "s7".into(),
                app: "Safari".into(),
                window_id: Some(3),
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
        }
    }

    #[test]
    fn body_never_enables_reasoning_and_sends_the_frame_window() {
        let body = request_body(&CerebrasConfig::default(), DEFAULT_MODEL, &request(false));
        assert_eq!(body["model"], "qwen-3.8-27b");
        assert_eq!(body["disable_reasoning"], true);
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
        assert!(text.contains("- open_url https://mail.google.com"));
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
        let body = request_body(client.config(), client.model_for(true), &request(true));
        assert_eq!(body["model"], ESCALATION_MODEL);
        assert_eq!(body["disable_reasoning"], true);
    }

    #[test]
    fn guide_prompt_forbids_input() {
        let prompt = system_prompt(
            Mode::Guide,
            CoordinateSpace::FramePixels,
            &request(false).frame,
            "",
        );
        assert!(prompt.contains("never click, type, press keys"));
        assert!(prompt.contains("pixels of the 1280x831 screenshot"));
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
