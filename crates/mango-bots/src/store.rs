use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use std::collections::HashMap;

use mango_protocol::bots::{
    Avatar, Bot, BotId, BotSettings, BotSpec, BotsError, ChatMessage, CustomComponent,
    CustomComponentSpec, Feedback, Folder, FolderId, GeneratedImage, GenerationStatus, Group,
    GroupId, GroupMember, GroupSpec, ImageGeneration, Part, Role, Schedule, ScheduledTask,
    ScheduledTaskSpec, TaskRunStatus, WorkTask, WorkTaskPriority, WorkTaskSpec, WorkTaskStatus,
};

use crate::{custom_ui, schedule};
use mango_protocol::session::SessionId;
use rusqlite::{Connection, OptionalExtension, Row, params};

const SCHEMA: &str = "
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS bots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    shape TEXT NOT NULL,
    color TEXT NOT NULL,
    provider TEXT NOT NULL,
    acp_model TEXT,
    effort TEXT,
    soul TEXT NOT NULL,
    instructions TEXT NOT NULL,
    turn_reminder TEXT NOT NULL DEFAULT '',
    workspace TEXT,
    extra_args TEXT NOT NULL DEFAULT '',
    eyes TEXT
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    role INTEGER NOT NULL,
    parts TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL,
    agent_session INTEGER,
    agent_name TEXT,
    agent_program TEXT,
    peer_place TEXT,
    peer_avatar TEXT
);
CREATE INDEX IF NOT EXISTS messages_by_bot ON messages (bot, id);
CREATE TABLE IF NOT EXISTS memory (
    id INTEGER PRIMARY KEY,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    schedule TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    anchor_ms INTEGER NOT NULL,
    last_run_ms INTEGER,
    last_status TEXT NOT NULL DEFAULT 'idle',
    last_output TEXT
);
CREATE INDEX IF NOT EXISTS scheduled_tasks_by_bot ON scheduled_tasks (bot, id);
CREATE TABLE IF NOT EXISTS work_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    priority TEXT NOT NULL,
    bot INTEGER REFERENCES bots (id) ON DELETE SET NULL,
    worker_session INTEGER,
    worker_name TEXT,
    position INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_tasks_by_status ON work_tasks (status, position);
DROP TABLE IF EXISTS delegations;
DROP TABLE IF EXISTS automated_tasks;
DROP TABLE IF EXISTS composio_connections;
DROP TABLE IF EXISTS local_mcps;
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_components (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    props TEXT NOT NULL,
    template TEXT NOT NULL,
    sample_data TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    created_by INTEGER,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS generations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    revised_prompt TEXT,
    tool TEXT NOT NULL,
    status TEXT NOT NULL,
    image TEXT,
    feedback TEXT,
    started_at_ms INTEGER NOT NULL,
    finished_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS generations_by_bot ON generations (bot, id);
CREATE TABLE IF NOT EXISTS bot_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    folder INTEGER REFERENCES bot_folders (id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS bot_group_members (
    group_id INTEGER NOT NULL REFERENCES bot_groups (id) ON DELETE CASCADE,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    reply_without_mention INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, bot)
);
CREATE TABLE IF NOT EXISTS bot_worker_groups (
    session INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES bot_groups (id) ON DELETE CASCADE,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_group_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL REFERENCES bot_groups (id) ON DELETE CASCADE,
    role INTEGER NOT NULL,
    bot INTEGER,
    name TEXT,
    avatar TEXT,
    parts TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_group_messages_by_group ON bot_group_messages (group_id, id);
";
const MEMBER: i64 = 9;
const NOTICE: i64 = 10;
const MISSING_FOLDER: &str = "that folder no longer exists";
const MISSING_GROUP: &str = "that group no longer exists";
const GALLERY_LIMIT: usize = 200;
const REMOVED_GENERATION: &str = "removed from the gallery";
const UNFINISHED_GENERATION: &str = "the daemon restarted before the image came back";
const GENERATION_COLUMNS: &str =
    "id, prompt, revised_prompt, tool, status, image, feedback, started_at_ms, finished_at_ms";

pub(crate) const LEGACY_DEFAULT_INSTRUCTIONS: &[&str] = &[
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Orchestration of your own workers: launch terminal workers in a project directory (`create_agent`, you pick the coding agent program), list them (`agents`), send non-blocking tasks (`prompt_agent`), inspect or wait when asked (`read_agent`, `wait_agent`), and close finished or unneeded workers (`close_agent`). You see and act only on your own workers. Workers cannot start sessions of their own; they may use their own in-process subagents.\n- Critical-only reporting: your workers report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to your workers (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Agent delegation: list agents (`agents`), spawn new sessions in a project directory (`create_agent`), send non-blocking tasks (`prompt_agent`), inspect or wait when asked (`read_agent`, `wait_agent`), and close finished or unneeded sessions (`close_agent`).\n- Critical-only reporting: delegated agents report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Agent delegation: list agents (`agents`), spawn new sessions (`create_agent`), send non-blocking tasks (`prompt_agent`), and inspect or wait when asked (`read_agent`, `wait_agent`).\n- Critical-only reporting: delegated agents report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
];
const LEGACY_DEFAULT_TURN_REMINDERS: &[&str] = &[
    "Mango bot reminder: Prefer delegating coding/implementation work to your own workers (`create_agent`, `prompt_agent`, `close_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
    "Mango bot reminder: Prefer delegating coding/implementation work to agents (`create_agent`, `prompt_agent`, `close_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
    "Mango bot reminder: Prefer delegating coding/implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
];

pub(crate) fn normalize_legacy_defaults(spec: &mut BotSpec) {
    if LEGACY_DEFAULT_INSTRUCTIONS.contains(&spec.instructions.as_str()) {
        spec.instructions.clear();
    }
}

const COMPACTION: i64 = 3;
const CLEAR: i64 = 6;
const SIDE_ASK: i64 = 7;
const SIDE_REPLY: i64 = 8;
const KEPT_BEFORE_COMPACTION: u32 = 10;
const GENERATIVE_UI_KEY: &str = "composable_ui_enabled";
const MANGO_VERSION_KEY: &str = "mango_version";
const MANGO_INSTRUCTIONS_KEY: &str = "mango_instructions_digest";

const BOT_COLUMNS: &str = "id, name, shape, color, provider, effort, soul, instructions, workspace, extra_args, acp_model, eyes";
const TASK_COLUMNS: &str =
    "id, bot, name, prompt, schedule, enabled, anchor_ms, last_run_ms, last_status, last_output";
const CUSTOM_COMPONENT_COLUMNS: &str = "slug, name, description, props, template, sample_data, enabled, created_by, created_at_ms, updated_at_ms";
const WORK_TASK_COLUMNS: &str = "id, title, description, status, priority, bot, worker_session, worker_name, position, created_at_ms, updated_at_ms";

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        migrate(&connection)?;
        connection.execute(
            "UPDATE scheduled_tasks SET last_status = CASE last_status WHEN 'running' THEN 'failed' ELSE 'skipped' END,
             last_output = CASE last_status WHEN 'running' THEN 'the daemon restarted before the run finished' ELSE 'skipped: the daemon restarted before it ran' END
             WHERE last_status IN ('queued', 'running')",
            [],
        )?;
        Ok(Self(Mutex::new(connection)))
    }

    pub(crate) fn bots(&self) -> Result<Vec<Bot>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!("SELECT {BOT_COLUMNS} FROM bots ORDER BY id"))
            .map_err(storage)?;
        let rows = statement.query_map([], bot).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn bot(&self, id: BotId) -> Result<Bot, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {BOT_COLUMNS} FROM bots WHERE id = ?1"),
                [id.0],
                bot,
            )
            .optional()
            .map_err(storage)?
            .ok_or(BotsError::NotFound(id))
    }

    pub(crate) fn create(&self, spec: BotSpec) -> Result<Bot, BotsError> {
        let connection = self.connection();
        connection
            .execute(
                "INSERT INTO bots (name, shape, color, provider, effort, soul, instructions, workspace, extra_args, acp_model, eyes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.workspace,
                    spec.extra_args,
                    spec.model,
                    spec.avatar.eyes
                ],
            )
            .map_err(storage)?;
        let id = BotId(u64::try_from(connection.last_insert_rowid()).map_err(storage)?);
        Ok(Bot { id, spec })
    }

    pub(crate) fn update(&self, id: BotId, spec: BotSpec) -> Result<Bot, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE bots SET name = ?2, shape = ?3, color = ?4, provider = ?5,
                 effort = ?6, soul = ?7, instructions = ?8,
                 workspace = ?9, extra_args = ?10, acp_model = ?11, eyes = ?12 WHERE id = ?1",
                params![
                    id.0,
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.workspace,
                    spec.extra_args,
                    spec.model,
                    spec.avatar.eyes
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(id));
        }
        Ok(Bot { id, spec })
    }

    pub(crate) fn delete(&self, id: BotId) -> Result<(), BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let changed = transaction
            .execute("DELETE FROM bots WHERE id = ?1", [id.0])
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(id));
        }
        transaction
            .execute(
                "UPDATE custom_components SET created_by = NULL WHERE created_by = ?1",
                [id.0],
            )
            .map_err(storage)?;
        transaction.commit().map_err(storage)
    }

    pub(crate) fn custom_components(&self) -> Result<Vec<CustomComponent>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {CUSTOM_COMPONENT_COLUMNS} FROM custom_components ORDER BY name COLLATE NOCASE, slug"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map([], custom_component_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn custom_component(
        &self,
        slug: &str,
    ) -> Result<Option<CustomComponent>, BotsError> {
        custom_component(&self.connection(), slug)
    }

    pub(crate) fn save_custom_component(
        &self,
        slug: &str,
        author: Option<BotId>,
        base_updated_at_ms: Option<u64>,
        now_ms: u64,
        build: impl FnOnce(Option<&CustomComponentSpec>) -> Result<CustomComponentSpec, BotsError>,
    ) -> Result<CustomComponent, BotsError> {
        let connection = self.connection();
        let current = custom_component(&connection, slug)?;
        if let Some(current) = current {
            check_author(&current, author)?;
            match (author, base_updated_at_ms) {
                (None, None) => {
                    return Err(BotsError::Refused(format!(
                        "a custom component {slug} already exists; pick another slug"
                    )));
                }
                (None, Some(base)) if base != current.updated_at_ms => {
                    return Err(BotsError::Refused(format!(
                        "{} changed since you opened it; open it again to see the latest",
                        current.spec.name
                    )));
                }
                _ => {}
            }
            let mut spec = build(Some(&current.spec))?;
            if author.is_some() {
                spec.enabled = current.spec.enabled;
            }
            let props = serde_json::to_string(&spec.props).map_err(storage)?;
            connection
                .execute(
                    "UPDATE custom_components SET name = ?2, description = ?3, props = ?4, template = ?5,
                     sample_data = ?6, enabled = ?7, updated_at_ms = ?8 WHERE slug = ?1",
                    params![
                        spec.slug,
                        spec.name,
                        spec.description,
                        props,
                        spec.template,
                        spec.sample_data,
                        spec.enabled,
                        now_ms
                    ],
                )
                .map_err(storage)?;
            return Ok(CustomComponent {
                spec,
                updated_at_ms: now_ms,
                ..current
            });
        }
        let mut spec = build(None)?;
        if author.is_some() {
            spec.enabled = true;
        }
        let count = |filter: &str, bot: Option<u64>| -> Result<usize, BotsError> {
            connection
                .query_row(
                    &format!("SELECT COUNT(*) FROM custom_components{filter}"),
                    rusqlite::params_from_iter(bot),
                    |row| row.get::<_, i64>(0),
                )
                .map_err(storage)
                .map(|count| usize::try_from(count).unwrap_or(usize::MAX))
        };
        if count("", None)? >= custom_ui::MAX_COMPONENTS {
            return Err(BotsError::Refused(format!(
                "this machine already keeps {} custom components; delete one first",
                custom_ui::MAX_COMPONENTS
            )));
        }
        if let Some(bot) = author
            && count(" WHERE created_by = ?1", Some(bot.0))? >= custom_ui::MAX_COMPONENTS_PER_BOT
        {
            return Err(BotsError::Refused(format!(
                "you already created {} custom components; reuse or delete one first",
                custom_ui::MAX_COMPONENTS_PER_BOT
            )));
        }
        let props = serde_json::to_string(&spec.props).map_err(storage)?;
        connection
            .execute(
                "INSERT INTO custom_components (slug, name, description, props, template, sample_data, enabled, created_by, created_at_ms, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                params![
                    spec.slug,
                    spec.name,
                    spec.description,
                    props,
                    spec.template,
                    spec.sample_data,
                    spec.enabled,
                    author.map(|bot| bot.0),
                    now_ms
                ],
            )
            .map_err(storage)?;
        Ok(CustomComponent {
            spec,
            created_by_bot: author,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        })
    }

    pub(crate) fn set_custom_component_enabled(
        &self,
        slug: &str,
        enabled: bool,
        now_ms: u64,
    ) -> Result<CustomComponent, BotsError> {
        let connection = self.connection();
        connection
            .execute(
                "UPDATE custom_components SET enabled = ?2, updated_at_ms = ?3 WHERE slug = ?1",
                params![slug, enabled, now_ms],
            )
            .map_err(storage)?;
        custom_component(&connection, slug)?
            .ok_or_else(|| BotsError::Refused(format!("there is no custom component {slug}")))
    }

    pub(crate) fn delete_custom_component(
        &self,
        slug: &str,
        author: Option<BotId>,
    ) -> Result<(), BotsError> {
        let connection = self.connection();
        let current = custom_component(&connection, slug)?
            .ok_or_else(|| BotsError::Refused(format!("there is no custom component {slug}")))?;
        check_author(&current, author)?;
        if author.is_some() && !current.spec.enabled {
            return Err(BotsError::Refused(format!(
                "the owner turned off the custom component {slug}; only the owner can delete it"
            )));
        }
        connection
            .execute("DELETE FROM custom_components WHERE slug = ?1", [slug])
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn history(&self, id: BotId, last: u32) -> Result<Vec<ChatMessage>, BotsError> {
        messages_since(&self.connection(), id, 0, last)
    }

    pub(crate) fn message(
        &self,
        id: BotId,
        message_id: u64,
    ) -> Result<Option<ChatMessage>, BotsError> {
        self.connection()
            .query_row(
                "SELECT id, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place, peer_avatar FROM messages
                 WHERE bot = ?1 AND id = ?2",
                params![id.0, message_id],
                message_row,
            )
            .optional()
            .map_err(storage)?
            .map(decode_message)
            .transpose()
    }

    pub(crate) fn visible_history(
        &self,
        id: BotId,
        last: u32,
    ) -> Result<Vec<ChatMessage>, BotsError> {
        let connection = self.connection();
        let clear = latest_id(&connection, id, CLEAR)?;
        let compaction = latest_id(&connection, id, COMPACTION)?;
        let first = if clear >= compaction {
            clear
        } else {
            first_kept_id(&connection, id, clear, compaction)?
        };
        messages_since(&connection, id, first, last)
    }

    pub(crate) fn uncompacted(
        &self,
        id: BotId,
    ) -> Result<(Option<ChatMessage>, Vec<ChatMessage>), BotsError> {
        uncompacted(&self.connection(), id)
    }

    pub(crate) fn add_message(&self, id: BotId, message: &ChatMessage) -> Result<u64, BotsError> {
        insert_message(&self.connection(), id, message)
    }

    pub(crate) fn add_messages(
        &self,
        id: BotId,
        messages: &[&ChatMessage],
    ) -> Result<Vec<u64>, BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let ids = messages
            .iter()
            .map(|message| insert_message(&transaction, id, message))
            .collect::<Result<Vec<_>, _>>()?;
        transaction.commit().map_err(storage)?;
        Ok(ids)
    }

    pub(crate) fn latest_clear(&self, id: BotId) -> Result<u64, BotsError> {
        Ok(latest_id(&self.connection(), id, CLEAR)?.unsigned_abs())
    }

    pub(crate) fn editable_parts(
        &self,
        id: BotId,
        message_id: u64,
    ) -> Result<Vec<Part>, BotsError> {
        editable_parts(&self.connection(), id, message_id)
    }

    pub(crate) fn rewind_user_message(
        &self,
        id: BotId,
        message_id: u64,
    ) -> Result<Vec<String>, BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let parts = editable_parts(&transaction, id, message_id)?;
        let kept = attachment_ids(&parts);
        let mut orphaned = Vec::new();
        {
            let mut statement = transaction
                .prepare("SELECT parts FROM messages WHERE bot = ?1 AND id > ?2")
                .map_err(storage)?;
            let rows = statement
                .query_map(params![id.0, message_id], |row| row.get::<_, String>(0))
                .map_err(storage)?;
            for row in rows {
                let later: Vec<Part> =
                    serde_json::from_str(&row.map_err(storage)?).map_err(storage)?;
                orphaned.extend(
                    attachment_ids(&later)
                        .into_iter()
                        .filter(|attachment| !kept.contains(attachment)),
                );
            }
        }
        orphaned.retain(|attachment| {
            let referenced = transaction
                .query_row(
                    "SELECT 1 FROM messages WHERE bot = ?1 AND id < ?2 AND instr(parts, ?3) > 0 LIMIT 1",
                    params![id.0, message_id, format!("\"{attachment}\"")],
                    |_| Ok(()),
                )
                .optional();
            !matches!(referenced, Ok(Some(())))
        });
        transaction
            .execute(
                "DELETE FROM messages WHERE bot = ?1 AND id >= ?2",
                params![id.0, message_id],
            )
            .map_err(storage)?;
        transaction.commit().map_err(storage)?;
        Ok(orphaned)
    }

    pub(crate) fn begin_fresh_sessions(
        &self,
        version: &str,
        digest: &str,
        boundary: impl Fn(Option<&ChatMessage>, &[ChatMessage]) -> ChatMessage,
    ) -> Result<(), BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let applied = (
            meta_value(&transaction, MANGO_VERSION_KEY)?,
            meta_value(&transaction, MANGO_INSTRUCTIONS_KEY)?,
        );
        if applied.0.as_deref() == Some(version) && applied.1.as_deref() == Some(digest) {
            return Ok(());
        }
        let ids = transaction
            .prepare("SELECT id FROM bots ORDER BY id")
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| row.get::<_, u64>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .map_err(storage)?;
        for id in ids.into_iter().map(BotId) {
            let (previous, messages) = match uncompacted(&transaction, id) {
                Ok(found) => found,
                Err(error) => {
                    eprintln!("bots cannot read the history of bot {}: {error:?}", id.0);
                    continue;
                }
            };
            if !messages.is_empty() {
                insert_message(&transaction, id, &boundary(previous.as_ref(), &messages))?;
            }
        }
        set_meta(&transaction, MANGO_VERSION_KEY, version)?;
        set_meta(&transaction, MANGO_INSTRUCTIONS_KEY, digest)?;
        transaction.commit().map_err(storage)
    }

    pub(crate) fn settings(&self) -> Result<BotSettings, BotsError> {
        let generative_ui = meta_value(&self.connection(), GENERATIVE_UI_KEY)?;
        Ok(BotSettings {
            generative_ui: generative_ui.is_none_or(|value| value != "0"),
        })
    }

    pub(crate) fn set_settings(&self, settings: &BotSettings) -> Result<(), BotsError> {
        set_meta(
            &self.connection(),
            GENERATIVE_UI_KEY,
            if settings.generative_ui { "1" } else { "0" },
        )
    }

    pub(crate) fn memory(&self, id: BotId) -> Result<Vec<String>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT text FROM memory WHERE bot = ?1 ORDER BY id")
            .map_err(storage)?;
        let rows = statement
            .query_map([id.0], |row| row.get(0))
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn set_memory(&self, id: BotId, memory: &[String]) -> Result<(), BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        transaction
            .execute("DELETE FROM memory WHERE bot = ?1", [id.0])
            .map_err(storage)?;
        for text in memory {
            transaction
                .execute(
                    "INSERT INTO memory (bot, text) VALUES (?1, ?2)",
                    params![id.0, text],
                )
                .map_err(storage)?;
        }
        transaction.commit().map_err(storage)
    }

    pub(crate) fn tasks(&self, bot: BotId) -> Result<Vec<ScheduledTask>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE bot = ?1 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([bot.0], task_row).map_err(storage)?;
        rows.map(|row| row.map(|(task, _)| task))
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)
    }

    pub(crate) fn task(&self, bot: BotId, id: u64) -> Result<ScheduledTask, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE bot = ?1 AND id = ?2"),
                params![bot.0, id],
                task_row,
            )
            .optional()
            .map_err(storage)?
            .map(|(task, _)| task)
            .ok_or_else(|| BotsError::Refused(format!("there is no scheduled task {id}")))
    }

    pub(crate) fn scheduled_tasks(&self) -> Result<Vec<(ScheduledTask, u64)>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE enabled = 1 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([], task_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn task_count(&self, bot: BotId) -> Result<usize, BotsError> {
        self.connection()
            .query_row(
                "SELECT COUNT(*) FROM scheduled_tasks WHERE bot = ?1",
                [bot.0],
                |row| row.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn create_task(
        &self,
        bot: BotId,
        spec: &ScheduledTaskSpec,
        now_ms: u64,
    ) -> Result<ScheduledTask, BotsError> {
        let id = {
            let connection = self.connection();
            connection
                .execute(
                    "INSERT INTO scheduled_tasks (bot, name, prompt, schedule, enabled, anchor_ms, last_status)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'idle')",
                    params![
                        bot.0,
                        spec.name,
                        spec.prompt,
                        schedule_text(&spec.schedule)?,
                        i64::from(spec.enabled),
                        now_ms,
                    ],
                )
                .map_err(storage)?;
            u64::try_from(connection.last_insert_rowid()).map_err(storage)?
        };
        self.task(bot, id)
    }

    pub(crate) fn update_task(
        &self,
        bot: BotId,
        id: u64,
        spec: &ScheduledTaskSpec,
        now_ms: u64,
    ) -> Result<ScheduledTask, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE scheduled_tasks
                 SET anchor_ms = CASE WHEN schedule != ?5 OR enabled != ?6 THEN ?7 ELSE anchor_ms END,
                     name = ?3, prompt = ?4, schedule = ?5, enabled = ?6
                 WHERE bot = ?1 AND id = ?2",
                params![
                    bot.0,
                    id,
                    spec.name,
                    spec.prompt,
                    schedule_text(&spec.schedule)?,
                    i64::from(spec.enabled),
                    now_ms,
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no scheduled task {id}"
            )));
        }
        self.task(bot, id)
    }

    pub(crate) fn delete_task(&self, bot: BotId, id: u64) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute(
                "DELETE FROM scheduled_tasks WHERE bot = ?1 AND id = ?2",
                params![bot.0, id],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no scheduled task {id}"
            )));
        }
        Ok(())
    }

    pub(crate) fn advance_task(&self, id: u64, slot_ms: u64) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE scheduled_tasks SET anchor_ms = ?2 WHERE id = ?1",
                params![id, slot_ms],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn fail_unfinished_tasks(&self) -> rusqlite::Result<()> {
        self.connection().execute(
            "UPDATE scheduled_tasks
                 SET last_status = ?1, last_output = 'the daemon restarted before the task finished'
                 WHERE last_status IN (?2, ?3)",
            params![
                status_as_str(TaskRunStatus::Failed),
                status_as_str(TaskRunStatus::Queued),
                status_as_str(TaskRunStatus::Running)
            ],
        )?;
        Ok(())
    }

    pub(crate) fn record_task(
        &self,
        bot: BotId,
        id: u64,
        status: TaskRunStatus,
        ran_at_ms: Option<u64>,
        output: Option<&str>,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE scheduled_tasks
                 SET last_status = ?3, last_run_ms = COALESCE(?4, last_run_ms),
                     last_output = COALESCE(?5, last_output)
                 WHERE bot = ?1 AND id = ?2",
                params![bot.0, id, status_as_str(status), ran_at_ms, output],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn work_tasks(&self, bot: Option<BotId>) -> Result<Vec<WorkTask>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {WORK_TASK_COLUMNS} FROM work_tasks
                 WHERE ?1 IS NULL OR bot = ?1
                 ORDER BY position, id"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map([bot.map(|bot| bot.0)], work_task_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn add_generation(
        &self,
        bot: BotId,
        generation: &ImageGeneration,
    ) -> Result<ImageGeneration, BotsError> {
        let connection = self.connection();
        connection
            .execute(
                "INSERT INTO generations (bot, prompt, revised_prompt, tool, status, image, feedback, started_at_ms, finished_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    bot.0,
                    generation.prompt,
                    generation.revised_prompt,
                    generation.tool,
                    json_text(&generation.status)?,
                    generation.image.as_ref().map(json_text).transpose()?,
                    generation.feedback.as_ref().map(json_text).transpose()?,
                    generation.started_at_ms,
                    generation.finished_at_ms,
                ],
            )
            .map_err(storage)?;
        let id = u64::try_from(connection.last_insert_rowid()).map_err(storage)?;
        Ok(ImageGeneration {
            id,
            ..generation.clone()
        })
    }

    pub(crate) fn save_generation(
        &self,
        bot: BotId,
        generation: &ImageGeneration,
    ) -> Result<bool, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE generations
                 SET prompt = ?3, revised_prompt = ?4, status = ?5, image = ?6, finished_at_ms = ?7
                 WHERE bot = ?1 AND id = ?2",
                params![
                    bot.0,
                    generation.id,
                    generation.prompt,
                    generation.revised_prompt,
                    json_text(&generation.status)?,
                    generation.image.as_ref().map(json_text).transpose()?,
                    generation.finished_at_ms,
                ],
            )
            .map_err(storage)?;
        Ok(changed > 0)
    }

    pub(crate) fn rate_generation(
        &self,
        bot: BotId,
        id: u64,
        feedback: Option<Feedback>,
    ) -> Result<ImageGeneration, BotsError> {
        let connection = self.connection();
        let changed = connection
            .execute(
                "UPDATE generations SET feedback = ?3 WHERE bot = ?1 AND id = ?2",
                params![bot.0, id, feedback.as_ref().map(json_text).transpose()?],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!("there is no image {id}")));
        }
        connection
            .query_row(
                &format!("SELECT {GENERATION_COLUMNS} FROM generations WHERE bot = ?1 AND id = ?2"),
                params![bot.0, id],
                generation_row,
            )
            .map_err(storage)
    }

    pub(crate) fn delete_generation(
        &self,
        bot: BotId,
        id: u64,
    ) -> Result<Option<GeneratedImage>, BotsError> {
        let connection = self.connection();
        let image: Option<Option<String>> = connection
            .query_row(
                "DELETE FROM generations WHERE bot = ?1 AND id = ?2 RETURNING image",
                params![bot.0, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?;
        let Some(image) = image else {
            return Err(BotsError::Refused(format!("there is no image {id}")));
        };
        image
            .map(|text| serde_json::from_str(&text).map_err(storage))
            .transpose()
    }

    pub(crate) fn fail_unfinished_generations(&self, now_ms: u64) -> rusqlite::Result<()> {
        let generating = serde_json::to_string(&GenerationStatus::Generating)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let failed =
            serde_json::to_string(&GenerationStatus::Failed(UNFINISHED_GENERATION.to_owned()))
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.connection().execute(
            "UPDATE generations SET status = ?2, finished_at_ms = ?3 WHERE status = ?1",
            params![generating, failed, now_ms],
        )?;
        Ok(())
    }

    pub(crate) fn generations(&self, bot: BotId) -> Result<Vec<ImageGeneration>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {GENERATION_COLUMNS} FROM generations
                 WHERE bot = ?1 ORDER BY id DESC LIMIT ?2"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map(params![bot.0, GALLERY_LIMIT], generation_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn work_task(&self, id: u64) -> Result<WorkTask, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {WORK_TASK_COLUMNS} FROM work_tasks WHERE id = ?1"),
                [id],
                work_task_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| BotsError::Refused(format!("there is no task {id}")))
    }

    pub(crate) fn work_task_count(&self, bot: Option<BotId>) -> Result<usize, BotsError> {
        self.connection()
            .query_row(
                "SELECT COUNT(*) FROM work_tasks WHERE ?1 IS NULL OR bot = ?1",
                [bot.map(|bot| bot.0)],
                |row| row.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn create_work_task(
        &self,
        spec: &WorkTaskSpec,
        now_ms: u64,
    ) -> Result<WorkTask, BotsError> {
        let id = {
            let connection = self.connection();
            connection
                .execute(
                    "INSERT INTO work_tasks (title, description, status, priority, bot, worker_session, worker_name, position, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                             (SELECT COALESCE(MAX(position) + 1, 0) FROM work_tasks WHERE status = ?3),
                             ?8, ?8)",
                    params![
                        spec.title,
                        spec.description,
                        spec.status.as_str(),
                        spec.priority.as_str(),
                        spec.bot.map(|bot| bot.0),
                        spec.worker.map(|worker| worker.0),
                        spec.worker_name,
                        now_ms,
                    ],
                )
                .map_err(storage)?;
            u64::try_from(connection.last_insert_rowid()).map_err(storage)?
        };
        self.work_task(id)
    }

    pub(crate) fn update_work_task(
        &self,
        id: u64,
        spec: &WorkTaskSpec,
        now_ms: u64,
    ) -> Result<WorkTask, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE work_tasks
                 SET position = CASE WHEN status = ?4 THEN position
                         ELSE (SELECT COALESCE(MAX(position) + 1, 0) FROM work_tasks WHERE status = ?4) END,
                     title = ?2, description = ?3, status = ?4, priority = ?5, bot = ?6,
                     worker_session = ?7, worker_name = ?8, updated_at_ms = ?9
                 WHERE id = ?1",
                params![
                    id,
                    spec.title,
                    spec.description,
                    spec.status.as_str(),
                    spec.priority.as_str(),
                    spec.bot.map(|bot| bot.0),
                    spec.worker.map(|worker| worker.0),
                    spec.worker_name,
                    now_ms,
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!("there is no task {id}")));
        }
        self.work_task(id)
    }

    pub(crate) fn move_work_task(
        &self,
        id: u64,
        status: WorkTaskStatus,
        index: u32,
        now_ms: u64,
    ) -> Result<WorkTask, BotsError> {
        {
            let mut connection = self.connection();
            let transaction = connection.transaction().map_err(storage)?;
            let exists = transaction
                .query_row("SELECT 1 FROM work_tasks WHERE id = ?1", [id], |_| Ok(()))
                .optional()
                .map_err(storage)?;
            if exists.is_none() {
                return Err(BotsError::Refused(format!("there is no task {id}")));
            }
            let mut column: Vec<u64> = {
                let mut statement = transaction
                    .prepare(
                        "SELECT id FROM work_tasks WHERE status = ?1 AND id != ?2 ORDER BY position, id",
                    )
                    .map_err(storage)?;
                statement
                    .query_map(params![status.as_str(), id], |row| row.get(0))
                    .map_err(storage)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(storage)?
            };
            let at = usize::try_from(index).map_or(column.len(), |index| index.min(column.len()));
            column.insert(at, id);
            transaction
                .execute(
                    "UPDATE work_tasks SET status = ?2, updated_at_ms = ?3 WHERE id = ?1",
                    params![id, status.as_str(), now_ms],
                )
                .map_err(storage)?;
            for (position, task) in column.iter().enumerate() {
                transaction
                    .execute(
                        "UPDATE work_tasks SET position = ?2 WHERE id = ?1",
                        params![task, i64::try_from(position).map_err(storage)?],
                    )
                    .map_err(storage)?;
            }
            transaction.commit().map_err(storage)?;
        }
        self.work_task(id)
    }

    pub(crate) fn prune_done_work_task(&self, bot: Option<BotId>) -> Result<bool, BotsError> {
        let removed = self
            .connection()
            .execute(
                "DELETE FROM work_tasks WHERE id = (
                     SELECT id FROM work_tasks WHERE status = ?1 AND (?2 IS NULL OR bot = ?2)
                     ORDER BY updated_at_ms, id LIMIT 1
                 )",
                params![WorkTaskStatus::Done.as_str(), bot.map(|bot| bot.0)],
            )
            .map_err(storage)?;
        Ok(removed > 0)
    }

    pub(crate) fn delete_work_task(&self, id: u64) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute("DELETE FROM work_tasks WHERE id = ?1", [id])
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!("there is no task {id}")));
        }
        Ok(())
    }

    pub(crate) fn set_model(&self, id: BotId, model: &str) -> Result<(), BotsError> {
        self.set_choice(id, "UPDATE bots SET acp_model = ?2 WHERE id = ?1", model)
    }

    pub(crate) fn set_effort(&self, id: BotId, effort: &str) -> Result<(), BotsError> {
        self.set_choice(id, "UPDATE bots SET effort = ?2 WHERE id = ?1", effort)
    }

    fn set_choice(&self, id: BotId, sql: &str, value: &str) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute(sql, params![id.0, value])
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(id));
        }
        Ok(())
    }

    pub(crate) fn folders(&self) -> Result<Vec<Folder>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT id, name FROM bot_folders ORDER BY name COLLATE NOCASE, id")
            .map_err(storage)?;
        let rows = statement
            .query_map([], |row| {
                Ok(Folder {
                    id: FolderId(row.get(0)?),
                    name: row.get(1)?,
                })
            })
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn create_folder(&self, name: &str) -> Result<Folder, BotsError> {
        let connection = self.connection();
        connection
            .execute("INSERT INTO bot_folders (name) VALUES (?1)", [name])
            .map_err(storage)?;
        Ok(Folder {
            id: FolderId(connection.last_insert_rowid() as u64),
            name: name.to_owned(),
        })
    }

    pub(crate) fn rename_folder(&self, id: FolderId, name: &str) -> Result<Folder, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE bot_folders SET name = ?2 WHERE id = ?1",
                params![id.0, name],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(MISSING_FOLDER.to_owned()));
        }
        Ok(Folder {
            id,
            name: name.to_owned(),
        })
    }

    pub(crate) fn delete_folder(&self, id: FolderId) -> Result<(), BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        transaction
            .execute("UPDATE bots SET folder = NULL WHERE folder = ?1", [id.0])
            .map_err(storage)?;
        transaction
            .execute(
                "UPDATE bot_groups SET folder = NULL WHERE folder = ?1",
                [id.0],
            )
            .map_err(storage)?;
        let removed = transaction
            .execute("DELETE FROM bot_folders WHERE id = ?1", [id.0])
            .map_err(storage)?;
        if removed == 0 {
            return Err(BotsError::Refused(MISSING_FOLDER.to_owned()));
        }
        transaction.commit().map_err(storage)
    }

    pub(crate) fn bot_folders(&self) -> Result<HashMap<BotId, FolderId>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT id, folder FROM bots WHERE folder IS NOT NULL")
            .map_err(storage)?;
        let rows = statement
            .query_map([], |row| Ok((BotId(row.get(0)?), FolderId(row.get(1)?))))
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn move_bot(&self, bot: BotId, folder: Option<FolderId>) -> Result<(), BotsError> {
        let connection = self.connection();
        check_folder(&connection, folder)?;
        let changed = connection
            .execute(
                "UPDATE bots SET folder = ?2 WHERE id = ?1",
                params![bot.0, folder.map(|folder| folder.0)],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(bot));
        }
        Ok(())
    }

    pub(crate) fn groups(&self) -> Result<Vec<Group>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT id, name, folder FROM bot_groups ORDER BY name COLLATE NOCASE, id")
            .map_err(storage)?;
        let rows = statement.query_map([], group_row).map_err(storage)?;
        let mut groups = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        for group in &mut groups {
            group.spec.members = group_members(&connection, group.id)?;
        }
        Ok(groups)
    }

    pub(crate) fn group(&self, id: GroupId) -> Result<Group, BotsError> {
        let connection = self.connection();
        let mut group = connection
            .query_row(
                "SELECT id, name, folder FROM bot_groups WHERE id = ?1",
                [id.0],
                group_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| BotsError::Refused(MISSING_GROUP.to_owned()))?;
        group.spec.members = group_members(&connection, id)?;
        Ok(group)
    }

    pub(crate) fn create_group(&self, spec: &GroupSpec) -> Result<Group, BotsError> {
        let id = {
            let mut connection = self.connection();
            let transaction = connection.transaction().map_err(storage)?;
            transaction
                .execute("INSERT INTO bot_groups (name) VALUES (?1)", [&spec.name])
                .map_err(storage)?;
            let id = GroupId(transaction.last_insert_rowid() as u64);
            insert_members(&transaction, id, &spec.members)?;
            transaction.commit().map_err(storage)?;
            id
        };
        self.group(id)
    }

    pub(crate) fn update_group(&self, id: GroupId, spec: &GroupSpec) -> Result<Group, BotsError> {
        {
            let mut connection = self.connection();
            let transaction = connection.transaction().map_err(storage)?;
            let changed = transaction
                .execute(
                    "UPDATE bot_groups SET name = ?2 WHERE id = ?1",
                    params![id.0, spec.name],
                )
                .map_err(storage)?;
            if changed == 0 {
                return Err(BotsError::Refused(MISSING_GROUP.to_owned()));
            }
            transaction
                .execute("DELETE FROM bot_group_members WHERE group_id = ?1", [id.0])
                .map_err(storage)?;
            insert_members(&transaction, id, &spec.members)?;
            transaction.commit().map_err(storage)?;
        }
        self.group(id)
    }

    pub(crate) fn delete_group(&self, id: GroupId) -> Result<(), BotsError> {
        let removed = self
            .connection()
            .execute("DELETE FROM bot_groups WHERE id = ?1", [id.0])
            .map_err(storage)?;
        if removed == 0 {
            return Err(BotsError::Refused(MISSING_GROUP.to_owned()));
        }
        Ok(())
    }

    pub(crate) fn move_group(
        &self,
        id: GroupId,
        folder: Option<FolderId>,
    ) -> Result<(), BotsError> {
        let connection = self.connection();
        check_folder(&connection, folder)?;
        let changed = connection
            .execute(
                "UPDATE bot_groups SET folder = ?2 WHERE id = ?1",
                params![id.0, folder.map(|folder| folder.0)],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(MISSING_GROUP.to_owned()));
        }
        Ok(())
    }

    pub(crate) fn link_worker_group(
        &self,
        session: SessionId,
        group: GroupId,
        bot: BotId,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "INSERT OR REPLACE INTO bot_worker_groups (session, group_id, bot) VALUES (?1, ?2, ?3)",
                params![session.0, group.0, bot.0],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn unlink_worker_group(&self, session: SessionId) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "DELETE FROM bot_worker_groups WHERE session = ?1",
                [session.0],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn worker_group(
        &self,
        session: SessionId,
    ) -> Result<Option<(GroupId, BotId)>, BotsError> {
        self.connection()
            .query_row(
                "SELECT group_id, bot FROM bot_worker_groups WHERE session = ?1",
                [session.0],
                |row| Ok((GroupId(row.get(0)?), BotId(row.get(1)?))),
            )
            .optional()
            .map_err(storage)
    }

    pub(crate) fn group_message(
        &self,
        id: GroupId,
        message_id: u64,
    ) -> Result<Option<ChatMessage>, BotsError> {
        self.connection()
            .query_row(
                "SELECT id, role, bot, name, avatar, parts, sent_at_ms FROM bot_group_messages
                 WHERE group_id = ?1 AND id = ?2",
                params![id.0, message_id],
                group_message_row,
            )
            .optional()
            .map_err(storage)?
            .map(decode_group_message)
            .transpose()
    }

    pub(crate) fn group_messages(
        &self,
        id: GroupId,
        after: u64,
        last: u32,
    ) -> Result<Vec<ChatMessage>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT id, role, bot, name, avatar, parts, sent_at_ms FROM bot_group_messages
                 WHERE group_id = ?1 AND id > ?2 ORDER BY id DESC LIMIT ?3",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map(params![id.0, after, last], group_message_row)
            .map_err(storage)?;
        let mut messages = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?
            .into_iter()
            .map(decode_group_message)
            .collect::<Result<Vec<_>, _>>()?;
        messages.reverse();
        Ok(messages)
    }

    pub(crate) fn add_group_message(
        &self,
        id: GroupId,
        message: &ChatMessage,
    ) -> Result<u64, BotsError> {
        let (role, bot, name, avatar) = match &message.role {
            Role::Member { bot, name, avatar } => (
                MEMBER,
                Some(bot.0),
                Some(name.as_str()),
                avatar
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()
                    .map_err(storage)?,
            ),
            Role::Notice => (NOTICE, None, None, None),
            _ => (0, None, None, None),
        };
        let parts = serde_json::to_string(&message.parts).map_err(storage)?;
        let connection = self.connection();
        connection
            .execute(
                "INSERT INTO bot_group_messages (group_id, role, bot, name, avatar, parts, sent_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id.0, role, bot, name, avatar, parts, message.sent_at_ms],
            )
            .map_err(|error| match error.sqlite_error_code() {
                Some(rusqlite::ErrorCode::ConstraintViolation) => {
                    BotsError::Refused(MISSING_GROUP.to_owned())
                }
                _ => storage(error),
            })?;
        Ok(connection.last_insert_rowid() as u64)
    }

    pub(crate) fn clear_group_messages(&self, id: GroupId) -> Result<(), BotsError> {
        self.connection()
            .execute("DELETE FROM bot_group_messages WHERE group_id = ?1", [id.0])
            .map_err(storage)?;
        Ok(())
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn latest_id(connection: &Connection, id: BotId, role: i64) -> Result<i64, BotsError> {
    connection
        .query_row(
            "SELECT COALESCE(MAX(id), 0) FROM messages WHERE bot = ?1 AND role = ?2",
            params![id.0, role],
            |row| row.get(0),
        )
        .map_err(storage)
}

fn latest_boundary_id(connection: &Connection, id: BotId) -> Result<i64, BotsError> {
    Ok(latest_id(connection, id, CLEAR)?.max(latest_id(connection, id, COMPACTION)?))
}

fn first_kept_id(
    connection: &Connection,
    id: BotId,
    clear: i64,
    compaction: i64,
) -> Result<i64, BotsError> {
    let first: Option<i64> = connection
        .query_row(
            "SELECT MIN(id) FROM (
                SELECT id FROM messages WHERE bot = ?1 AND id > ?2 AND id < ?3 ORDER BY id DESC LIMIT ?4
             )",
            params![id.0, clear, compaction, KEPT_BEFORE_COMPACTION],
            |row| row.get(0),
        )
        .map_err(storage)?;
    Ok(first.unwrap_or(compaction))
}

fn messages_since(
    connection: &Connection,
    id: BotId,
    first_id: i64,
    last: u32,
) -> Result<Vec<ChatMessage>, BotsError> {
    let mut statement = connection
        .prepare(
            "SELECT id, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place, peer_avatar FROM messages
             WHERE bot = ?1 AND id >= ?2 ORDER BY id DESC LIMIT ?3",
        )
        .map_err(storage)?;
    let rows = statement
        .query_map(params![id.0, first_id, last], message_row)
        .map_err(storage)?;
    let mut messages = Vec::new();
    for row in rows {
        messages.push(decode_message(row.map_err(storage)?)?);
    }
    messages.reverse();
    hydrate_generations(connection, id, &mut messages)?;
    Ok(messages)
}

fn hydrate_generations(
    connection: &Connection,
    id: BotId,
    messages: &mut [ChatMessage],
) -> Result<(), BotsError> {
    let mut statement = None;
    for part in messages
        .iter_mut()
        .flat_map(|message| message.parts.iter_mut())
    {
        let Part::Generation(generation) = part else {
            continue;
        };
        if statement.is_none() {
            statement = Some(
                connection
                    .prepare(&format!(
                        "SELECT {GENERATION_COLUMNS} FROM generations WHERE bot = ?1 AND id = ?2"
                    ))
                    .map_err(storage)?,
            );
        }
        let Some(statement) = statement.as_mut() else {
            continue;
        };
        match statement
            .query_row(params![id.0, generation.id], generation_row)
            .optional()
            .map_err(storage)?
        {
            Some(current) => *generation = current,
            None => {
                generation.status = GenerationStatus::Failed(REMOVED_GENERATION.to_owned());
                generation.image = None;
            }
        }
    }
    Ok(())
}

fn uncompacted(
    connection: &Connection,
    id: BotId,
) -> Result<(Option<ChatMessage>, Vec<ChatMessage>), BotsError> {
    let latest_boundary = connection
        .query_row(
            "SELECT id, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place, peer_avatar
             FROM messages WHERE bot = ?1 AND role IN (?2, ?3) ORDER BY id DESC LIMIT 1",
            params![id.0, COMPACTION, CLEAR],
            message_row,
        )
        .optional()
        .map_err(storage)?;
    let (after_id, previous) = match latest_boundary {
        Some(row) => (
            row.0,
            Some(decode_message(row)?).filter(|message| message.role != Role::Clear),
        ),
        None => (0, None),
    };
    let mut statement = connection
        .prepare(
            "SELECT id, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place, peer_avatar FROM messages
             WHERE bot = ?1 AND id > ?2 ORDER BY id ASC",
        )
        .map_err(storage)?;
    let rows = statement
        .query_map(params![id.0, after_id], message_row)
        .map_err(storage)?;
    let mut messages = Vec::new();
    for row in rows {
        messages.push(decode_message(row.map_err(storage)?)?);
    }
    Ok((previous, messages))
}

fn insert_message(
    connection: &Connection,
    id: BotId,
    message: &ChatMessage,
) -> Result<u64, BotsError> {
    let peer_avatar = match &message.role {
        Role::PeerBot {
            avatar: Some(avatar),
            ..
        } => Some(serde_json::to_string(avatar).map_err(storage)?),
        _ => None,
    };
    let (role, agent_session, agent_name, agent_program, peer_place) = match &message.role {
        Role::User => (0, None, None, None, None),
        Role::Bot | Role::Member { .. } | Role::Notice => (1, None, None, None, None),
        Role::Agent {
            session,
            name,
            program,
        } => (
            2,
            Some(session.0),
            Some(name.as_str()),
            program.as_deref(),
            None,
        ),
        Role::Compaction => (COMPACTION, None, None, None, None),
        Role::Clear => (CLEAR, None, None, None, None),
        Role::SideAsk => (SIDE_ASK, None, None, None, None),
        Role::SideReply => (SIDE_REPLY, None, None, None, None),
        Role::PeerBot {
            place, bot, name, ..
        } => (
            4,
            Some(bot.0),
            Some(name.as_str()),
            None,
            Some(place.as_str()),
        ),
        Role::Task { task, name } => (5, Some(*task), Some(name.as_str()), None, None),
    };
    let parts = serde_json::to_string(&message.parts).map_err(storage)?;
    connection
        .execute(
            "INSERT INTO messages (bot, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place, peer_avatar)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id.0,
                role,
                parts,
                message.sent_at_ms,
                agent_session,
                agent_name,
                agent_program,
                peer_place,
                peer_avatar
            ],
        )
        .map_err(storage)?;
    Ok(connection.last_insert_rowid() as u64)
}

fn editable_parts(
    connection: &Connection,
    id: BotId,
    message_id: u64,
) -> Result<Vec<Part>, BotsError> {
    let (role, parts) = connection
        .query_row(
            "SELECT role, parts FROM messages WHERE bot = ?1 AND id = ?2",
            params![id.0, message_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(|| BotsError::Refused("that message no longer exists".to_owned()))?;
    if role != 0 {
        return Err(BotsError::Refused(
            "only your own messages can be edited".to_owned(),
        ));
    }
    if (message_id as i64) <= latest_boundary_id(connection, id)? {
        return Err(BotsError::Refused(
            "messages before a compaction, clear or fresh session cannot be edited".to_owned(),
        ));
    }
    serde_json::from_str(&parts).map_err(storage)
}

fn attachment_ids(parts: &[Part]) -> Vec<String> {
    parts
        .iter()
        .filter_map(|part| match part {
            Part::StoredImage { attachment_id, .. }
            | Part::Video { attachment_id, .. }
            | Part::File { attachment_id, .. } => Some(attachment_id.clone()),
            _ => None,
        })
        .collect()
}

fn meta_value(connection: &Connection, key: &str) -> Result<Option<String>, BotsError> {
    connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .map_err(storage)
}

fn set_meta(connection: &Connection, key: &str, value: &str) -> Result<(), BotsError> {
    connection
        .execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(storage)?;
    Ok(())
}

fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    add_column_if_missing(connection, "bots", "effort", "TEXT")?;
    add_column_if_missing(connection, "bots", "acp_model", "TEXT")?;
    add_column_if_missing(connection, "bots", "turn_reminder", "TEXT")?;
    add_column_if_missing(connection, "bots", "workspace", "TEXT")?;
    add_column_if_missing(connection, "bots", "extra_args", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(connection, "bots", "eyes", "TEXT")?;
    add_column_if_missing(
        connection,
        "bots",
        "folder",
        "INTEGER REFERENCES bot_folders (id) ON DELETE SET NULL",
    )?;
    add_column_if_missing(connection, "messages", "agent_session", "INTEGER")?;
    add_column_if_missing(connection, "messages", "agent_name", "TEXT")?;
    add_column_if_missing(connection, "messages", "agent_program", "TEXT")?;
    add_column_if_missing(connection, "messages", "peer_place", "TEXT")?;
    add_column_if_missing(connection, "messages", "peer_avatar", "TEXT")?;
    drop_column_if_present(connection, "bots", "answer_prompts")?;
    drop_column_if_present(connection, "bots", "trust_worker_dirs")?;
    drop_column_if_present(connection, "bots", "terminal")?;
    drop_column_if_present(connection, "scheduled_tasks", "legacy_toolkit")?;
    clear_legacy_defaults(connection)?;
    rewrite_tool_parts(
        connection,
        "bots_call_user_parts_rewritten",
        "CallUser",
        "call_user",
    )?;
    rewrite_tool_parts(
        connection,
        "bots_show_parts_rewritten",
        "Show",
        "show_artifact",
    )?;
    rewrite_tool_parts(
        connection,
        "bots_composio_list_parts_rewritten",
        "ComposioList",
        "composio_list",
    )?;
    rewrite_tool_parts(
        connection,
        "bots_composio_execute_parts_rewritten",
        "ComposioExecute",
        "composio_execute",
    )?;
    Ok(())
}

fn rewrite_tool_parts(
    connection: &Connection,
    key: &str,
    variant: &str,
    tool: &str,
) -> rusqlite::Result<()> {
    let done: Option<String> = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    let rows = connection
        .prepare("SELECT id, parts FROM messages WHERE instr(parts, ?1) > 0")?
        .query_map([variant], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, parts) in rows {
        let Ok(mut parts) = serde_json::from_str::<serde_json::Value>(&parts) else {
            continue;
        };
        let mut changed = false;
        for part in parts.as_array_mut().into_iter().flatten() {
            let Some(action) = part.pointer_mut("/Tool/action") else {
                continue;
            };
            let input = if action.as_str() == Some(variant) {
                "{}".to_owned()
            } else if let Some(call) = action.get(variant) {
                call.to_string()
            } else {
                continue;
            };
            *action = serde_json::json!({
                "ToolCall": { "name": tool, "input": input }
            });
            changed = true;
        }
        if changed {
            connection.execute(
                "UPDATE messages SET parts = ?2 WHERE id = ?1",
                params![id, parts.to_string()],
            )?;
        }
    }
    connection.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [key])?;
    Ok(())
}

fn clear_legacy_defaults(connection: &Connection) -> rusqlite::Result<()> {
    const KEY: &str = "bots_legacy_defaults_cleared";
    let done: Option<String> = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |row| {
            row.get(0)
        })
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    for legacy in LEGACY_DEFAULT_INSTRUCTIONS {
        connection.execute(
            "UPDATE bots SET instructions = '' WHERE instructions = ?1",
            [legacy],
        )?;
    }
    let mut rows = connection
        .prepare("SELECT id, instructions, turn_reminder FROM bots WHERE turn_reminder <> ''")?;
    let mapped = rows.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut folded: Vec<(i64, String)> = Vec::new();
    for row in mapped {
        let (id, instructions, reminder) = row?;
        if LEGACY_DEFAULT_TURN_REMINDERS.contains(&reminder.as_str()) {
            continue;
        }
        let trimmed = reminder.trim();
        let merged = if instructions.trim().is_empty() {
            format!("Per-turn reminder from the old bot settings:\n{trimmed}")
        } else {
            format!(
                "{}\n\nPer-turn reminder from the old bot settings:\n{trimmed}",
                instructions.trim_end()
            )
        };
        folded.push((id, merged));
    }
    drop(rows);
    for (id, merged) in &folded {
        connection.execute(
            "UPDATE bots SET instructions = ?2, turn_reminder = '' WHERE id = ?1",
            params![id, merged],
        )?;
    }
    connection.execute(
        "UPDATE bots SET turn_reminder = '' WHERE turn_reminder <> ''",
        [],
    )?;
    connection.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [KEY])?;
    Ok(())
}

type MessageRow = (
    u64,
    i64,
    String,
    u64,
    Option<u64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn message_row(row: &Row<'_>) -> rusqlite::Result<MessageRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
        row.get(8)?,
    ))
}

fn decode_message(row: MessageRow) -> Result<ChatMessage, BotsError> {
    let (
        id,
        role,
        parts,
        sent_at_ms,
        agent_session,
        agent_name,
        agent_program,
        peer_place,
        peer_avatar,
    ) = row;
    let role = match role {
        0 => Role::User,
        2 => Role::Agent {
            session: SessionId(agent_session.unwrap_or_default()),
            name: agent_name.unwrap_or_default(),
            program: agent_program,
        },
        COMPACTION => Role::Compaction,
        CLEAR => Role::Clear,
        SIDE_ASK => Role::SideAsk,
        SIDE_REPLY => Role::SideReply,
        4 => Role::PeerBot {
            place: peer_place.unwrap_or_default(),
            bot: BotId(agent_session.unwrap_or_default()),
            name: agent_name.unwrap_or_default(),
            avatar: peer_avatar.and_then(|avatar| serde_json::from_str(&avatar).ok()),
        },
        5 => Role::Task {
            task: agent_session.unwrap_or_default(),
            name: agent_name.unwrap_or_default(),
        },
        _ => Role::Bot,
    };
    Ok(ChatMessage {
        id,
        role,
        parts: serde_json::from_str(&parts).map_err(storage)?,
        sent_at_ms,
    })
}

type GroupMessageRow = (
    u64,
    i64,
    Option<u64>,
    Option<String>,
    Option<String>,
    String,
    u64,
);

fn group_row(row: &Row<'_>) -> rusqlite::Result<Group> {
    Ok(Group {
        id: GroupId(row.get(0)?),
        spec: GroupSpec {
            name: row.get(1)?,
            members: Vec::new(),
        },
        folder: row.get::<_, Option<u64>>(2)?.map(FolderId),
    })
}

fn group_members(connection: &Connection, id: GroupId) -> Result<Vec<GroupMember>, BotsError> {
    let mut statement = connection
        .prepare(
            "SELECT bot, reply_without_mention FROM bot_group_members WHERE group_id = ?1 ORDER BY position",
        )
        .map_err(storage)?;
    let rows = statement
        .query_map([id.0], |row| {
            Ok(GroupMember {
                bot: BotId(row.get(0)?),
                reply_without_mention: row.get(1)?,
            })
        })
        .map_err(storage)?;
    rows.collect::<rusqlite::Result<_>>().map_err(storage)
}

fn insert_members(
    connection: &Connection,
    id: GroupId,
    members: &[GroupMember],
) -> Result<(), BotsError> {
    for (position, member) in members.iter().enumerate() {
        connection
            .execute(
                "INSERT INTO bot_group_members (group_id, bot, position, reply_without_mention) VALUES (?1, ?2, ?3, ?4)",
                params![id.0, member.bot.0, position, member.reply_without_mention],
            )
            .map_err(|error| match error.sqlite_error_code() {
                Some(rusqlite::ErrorCode::ConstraintViolation) => BotsError::NotFound(member.bot),
                _ => storage(error),
            })?;
    }
    Ok(())
}

fn check_folder(connection: &Connection, folder: Option<FolderId>) -> Result<(), BotsError> {
    let Some(folder) = folder else {
        return Ok(());
    };
    connection
        .query_row(
            "SELECT 1 FROM bot_folders WHERE id = ?1",
            [folder.0],
            |_| Ok(()),
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(|| BotsError::Refused(MISSING_FOLDER.to_owned()))
}

fn group_message_row(row: &Row<'_>) -> rusqlite::Result<GroupMessageRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn decode_group_message(row: GroupMessageRow) -> Result<ChatMessage, BotsError> {
    let (id, role, bot, name, avatar, parts, sent_at_ms) = row;
    let role = match role {
        MEMBER => Role::Member {
            bot: BotId(bot.unwrap_or_default()),
            name: name.unwrap_or_default(),
            avatar: avatar.and_then(|avatar| serde_json::from_str(&avatar).ok()),
        },
        NOTICE => Role::Notice,
        _ => Role::User,
    };
    Ok(ChatMessage {
        id,
        role,
        parts: serde_json::from_str(&parts).map_err(storage)?,
        sent_at_ms,
    })
}

fn table_columns(connection: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    connection
        .prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |row| row.get(1))?
        .collect()
}

fn drop_column_if_present(
    connection: &Connection,
    table: &str,
    column: &str,
) -> rusqlite::Result<()> {
    if table_columns(connection, table)?
        .iter()
        .any(|existing| existing == column)
    {
        connection.execute(&format!("ALTER TABLE {table} DROP COLUMN {column}"), [])?;
    }
    Ok(())
}

fn add_column_if_missing(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> rusqlite::Result<()> {
    if !table_columns(connection, table)?
        .iter()
        .any(|existing| existing == column)
    {
        connection.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )?;
    }
    Ok(())
}

fn bot(row: &Row<'_>) -> rusqlite::Result<Bot> {
    Ok(Bot {
        id: BotId(row.get(0)?),
        spec: BotSpec {
            name: row.get(1)?,
            avatar: Avatar {
                shape: row.get(2)?,
                color: row.get(3)?,
                eyes: row.get(11)?,
            },
            provider: row.get(4)?,
            model: row.get(10)?,
            effort: row.get(5)?,
            soul: row.get(6)?,
            instructions: row.get(7)?,
            workspace: row.get(8)?,
            extra_args: row.get(9)?,
        },
    })
}

fn status_as_str(status: TaskRunStatus) -> &'static str {
    match status {
        TaskRunStatus::Idle => "idle",
        TaskRunStatus::Running => "running",
        TaskRunStatus::Succeeded => "succeeded",
        TaskRunStatus::Failed => "failed",
        TaskRunStatus::Queued => "queued",
        TaskRunStatus::Skipped => "skipped",
    }
}

fn parse_status(value: &str) -> TaskRunStatus {
    match value {
        "running" => TaskRunStatus::Running,
        "succeeded" => TaskRunStatus::Succeeded,
        "failed" => TaskRunStatus::Failed,
        "queued" => TaskRunStatus::Queued,
        "skipped" => TaskRunStatus::Skipped,
        _ => TaskRunStatus::Idle,
    }
}

fn schedule_text(schedule: &Schedule) -> Result<String, BotsError> {
    serde_json::to_string(schedule).map_err(storage)
}

fn task_row(row: &Row<'_>) -> rusqlite::Result<(ScheduledTask, u64)> {
    let schedule: String = row.get(4)?;
    let schedule: Schedule = serde_json::from_str(&schedule).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, error.into())
    })?;
    let enabled = row.get::<_, i64>(5)? != 0;
    let anchor_ms: u64 = row.get(6)?;
    let status: String = row.get(8)?;
    Ok((
        ScheduledTask {
            id: row.get(0)?,
            bot: BotId(row.get(1)?),
            next_run_ms: schedule::upcoming(&schedule, enabled, anchor_ms),
            spec: ScheduledTaskSpec {
                name: row.get(2)?,
                prompt: row.get(3)?,
                schedule,
                enabled,
            },
            last_run_ms: row.get(7)?,
            last_status: parse_status(&status),
            last_output: row.get(9)?,
        },
        anchor_ms,
    ))
}

fn custom_component(
    connection: &Connection,
    slug: &str,
) -> Result<Option<CustomComponent>, BotsError> {
    connection
        .query_row(
            &format!("SELECT {CUSTOM_COMPONENT_COLUMNS} FROM custom_components WHERE slug = ?1"),
            [slug],
            custom_component_row,
        )
        .optional()
        .map_err(storage)
}

fn check_author(current: &CustomComponent, author: Option<BotId>) -> Result<(), BotsError> {
    match author {
        Some(bot) if current.created_by_bot != Some(bot) => Err(BotsError::Refused(format!(
            "the custom component {} belongs to {}; render it, or save yours under another slug",
            current.spec.slug,
            if current.created_by_bot.is_some() {
                "another agent"
            } else {
                "the owner"
            }
        ))),
        _ => Ok(()),
    }
}

fn custom_component_row(row: &Row<'_>) -> rusqlite::Result<CustomComponent> {
    let props: String = row.get(3)?;
    Ok(CustomComponent {
        spec: CustomComponentSpec {
            slug: row.get(0)?,
            name: row.get(1)?,
            description: row.get(2)?,
            props: serde_json::from_str(&props).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    3,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?,
            template: row.get(4)?,
            sample_data: row.get(5)?,
            enabled: row.get(6)?,
        },
        created_by_bot: row.get::<_, Option<u64>>(7)?.map(BotId),
        created_at_ms: row.get(8)?,
        updated_at_ms: row.get(9)?,
    })
}

fn work_task_row(row: &Row<'_>) -> rusqlite::Result<WorkTask> {
    let text_error = |column: usize, value: String| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("unknown value {value}").into(),
        )
    };
    let status: String = row.get(3)?;
    let priority: String = row.get(4)?;
    Ok(WorkTask {
        id: row.get(0)?,
        spec: WorkTaskSpec {
            title: row.get(1)?,
            description: row.get(2)?,
            status: WorkTaskStatus::parse(&status).ok_or_else(|| text_error(3, status))?,
            priority: WorkTaskPriority::parse(&priority).ok_or_else(|| text_error(4, priority))?,
            bot: row.get::<_, Option<u64>>(5)?.map(BotId),
            worker: row.get::<_, Option<u64>>(6)?.map(SessionId),
            worker_name: row.get(7)?,
        },
        position: row.get(8)?,
        created_at_ms: row.get(9)?,
        updated_at_ms: row.get(10)?,
    })
}

fn json_text(value: &impl serde::Serialize) -> Result<String, BotsError> {
    serde_json::to_string(value).map_err(storage)
}

fn json_column<T: serde::de::DeserializeOwned>(
    row: &Row<'_>,
    column: usize,
) -> rusqlite::Result<Option<T>> {
    row.get::<_, Option<String>>(column)?
        .map(|text| {
            serde_json::from_str(&text).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    column,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .transpose()
}

fn generation_row(row: &Row<'_>) -> rusqlite::Result<ImageGeneration> {
    Ok(ImageGeneration {
        id: row.get(0)?,
        prompt: row.get(1)?,
        revised_prompt: row.get(2)?,
        tool: row.get(3)?,
        status: json_column(row, 4)?.ok_or(rusqlite::Error::InvalidColumnType(
            4,
            "status".to_owned(),
            rusqlite::types::Type::Null,
        ))?,
        image: json_column(row, 5)?,
        feedback: json_column(row, 6)?,
        started_at_ms: row.get(7)?,
        finished_at_ms: row.get(8)?,
    })
}

fn storage(error: impl std::fmt::Display) -> BotsError {
    eprintln!("bots storage failed: {error}");
    BotsError::Storage(error.to_string())
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::{Action, Outcome, Part};

    use super::*;

    fn component_spec(slug: &str) -> CustomComponentSpec {
        CustomComponentSpec {
            slug: slug.to_owned(),
            name: slug.to_owned(),
            description: String::new(),
            props: Vec::new(),
            template: r#"{"type":"divider"}"#.to_owned(),
            sample_data: "{}".to_owned(),
            enabled: false,
        }
    }

    #[test]
    fn custom_components_cap_each_agent_and_refuse_owner_overwrites() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-custom-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::open(&dir.join("bots.sqlite3")).unwrap();
        let bot = Some(BotId(7));
        for index in 0..custom_ui::MAX_COMPONENTS_PER_BOT {
            let slug = format!("card-{index}");
            let saved = store
                .save_custom_component(&slug, bot, None, 1, |_| Ok(component_spec(&slug)))
                .unwrap();
            assert!(saved.spec.enabled, "agents create enabled components");
        }
        let refused = store
            .save_custom_component("one-more", bot, None, 1, |_| Ok(component_spec("one-more")))
            .unwrap_err();
        assert!(
            matches!(&refused, BotsError::Refused(text) if text.contains("already created 50")),
            "{refused:?}"
        );
        let owner = store
            .save_custom_component("card-0", None, None, 2, |_| Ok(component_spec("card-0")))
            .unwrap_err();
        assert!(
            matches!(&owner, BotsError::Refused(text) if text.contains("already exists")),
            "{owner:?}"
        );
        let stale = store
            .save_custom_component("card-0", None, Some(0), 2, |_| Ok(component_spec("card-0")))
            .unwrap_err();
        assert!(
            matches!(&stale, BotsError::Refused(text) if text.contains("changed since you opened it")),
            "{stale:?}"
        );
        let edited = store
            .save_custom_component("card-0", None, Some(1), 3, |_| Ok(component_spec("card-0")))
            .unwrap();
        assert_eq!(
            (
                edited.spec.enabled,
                edited.created_by_bot,
                edited.updated_at_ms
            ),
            (false, bot, 3)
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_create_agent_part_stored_before_gh_user_still_loads() {
        let part = Part::Tool {
            call: 1,
            action: Action::CreateAgent {
                name: "worker".to_owned(),
                program: "cat".to_owned(),
                args: Vec::new(),
                cwd: None,
                parent: None,
                prompt: None,
                gh_user: None,
                trust: None,
            },
            outcome: None,
        };
        let mut stored = serde_json::to_value(vec![part.clone()]).unwrap();
        let fields = stored[0]["Tool"]["action"]["CreateAgent"]
            .as_object_mut()
            .unwrap();
        assert!(fields.remove("gh_user").is_some());
        assert!(fields.remove("trust").is_some());
        assert_eq!(
            serde_json::from_value::<Vec<Part>>(stored).unwrap(),
            vec![part]
        );
    }

    #[test]
    fn generations_round_trip_survive_restarts_as_failed_and_go_with_their_bot() {
        let path =
            std::env::temp_dir().join(format!("mango-generations-{}.sqlite3", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = Store::open(&path).unwrap();
        let bot = store.create(spec("Painter")).unwrap().id;
        let draft = ImageGeneration {
            id: 0,
            prompt: "a red apple".to_owned(),
            revised_prompt: None,
            tool: "image tool".to_owned(),
            status: GenerationStatus::Generating,
            image: None,
            feedback: None,
            started_at_ms: 10,
            finished_at_ms: None,
        };
        let pending = store.add_generation(bot, &draft).unwrap();
        let mut done = store.add_generation(bot, &draft).unwrap();
        done.status = GenerationStatus::Done;
        done.image = Some(GeneratedImage {
            attachment_id: "1-0-image.png".to_owned(),
            mime_type: "image/png".to_owned(),
            size: 68,
            width: 1,
            height: 2,
        });
        done.finished_at_ms = Some(20);
        assert!(store.save_generation(bot, &done).unwrap());
        let rated = store
            .rate_generation(bot, done.id, Some(Feedback::Bad))
            .unwrap();
        assert_eq!(
            rated,
            ImageGeneration {
                feedback: Some(Feedback::Bad),
                ..done.clone()
            }
        );
        stored(
            &store,
            bot,
            ChatMessage {
                id: 0,
                role: Role::Bot,
                parts: vec![Part::Generation(done.clone())],
                sent_at_ms: 30,
            },
        );
        assert_eq!(
            store.history(bot, 10).unwrap()[0].parts,
            vec![Part::Generation(rated.clone())]
        );
        drop(store);

        let reopened = Store::open(&path).unwrap();
        reopened.fail_unfinished_generations(9).unwrap();
        let listed = reopened.generations(bot).unwrap();
        assert_eq!(listed[0], rated);
        assert!(
            matches!(&listed[1].status, GenerationStatus::Failed(reason) if reason.contains("restarted")),
            "{listed:?}"
        );
        assert_eq!(listed[1].id, pending.id);
        assert_eq!(listed[1].finished_at_ms, Some(9));
        assert_eq!(
            reopened.delete_generation(bot, done.id).unwrap(),
            rated.image
        );
        assert!(reopened.delete_generation(bot, done.id).is_err());
        assert!(!reopened.save_generation(bot, &done).unwrap());
        let legacy: Vec<Part> = serde_json::from_value(serde_json::json!([{ "Generation": {
            "id": pending.id, "prompt": "p", "tool": "t", "status": "Generating", "started_at_ms": 5,
        }}]))
        .unwrap();
        assert!(matches!(
            &legacy[0],
            Part::Generation(ImageGeneration {
                image: None,
                feedback: None,
                ..
            })
        ));
        reopened.delete(bot).unwrap();
        assert!(reopened.generations(bot).unwrap().is_empty());
        drop(reopened);
        let _ = std::fs::remove_file(&path);
    }

    fn stored(store: &Store, bot: BotId, message: ChatMessage) -> ChatMessage {
        let id = store.add_message(bot, &message).unwrap();
        ChatMessage { id, ..message }
    }

    fn spec(name: &str) -> BotSpec {
        BotSpec {
            name: name.to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
                eyes: None,
            },
            provider: "p".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: None,
            extra_args: String::new(),
        }
    }

    #[test]
    fn existing_bots_get_empty_additional_parameters_and_the_field_round_trips() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-args-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        shape TEXT NOT NULL,
                        color TEXT NOT NULL,
                        provider TEXT NOT NULL,
                        effort TEXT,
                        soul TEXT NOT NULL,
                        instructions TEXT NOT NULL,
                        workspace TEXT
                    );
                    INSERT INTO bots (name, shape, color, provider, soul, instructions)
                    VALUES ('old', 'mug', '#ff6a1a', 'p', '', 'keep me');",
                )
                .unwrap();
        }
        let store = Store::open(&path).unwrap();
        let old = store.bots().unwrap().remove(0);
        assert_eq!(old.spec.extra_args, "");
        assert_eq!(old.spec.instructions, "keep me");

        let mut updated = old.spec.clone();
        updated.extra_args = "--model glm-5".to_owned();
        store.update(old.id, updated).unwrap();
        let created = store
            .create(BotSpec {
                extra_args: "--settings './a b.json'".to_owned(),
                ..spec("new")
            })
            .unwrap();
        drop(store);

        let reopened = Store::open(&path).unwrap();
        assert_eq!(
            reopened.bot(old.id).unwrap().spec.extra_args,
            "--model glm-5"
        );
        assert_eq!(
            reopened.bot(created.id).unwrap().spec.extra_args,
            "--settings './a b.json'"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tasks_left_queued_or_running_fail_and_others_keep_their_status() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        let statuses = [
            TaskRunStatus::Queued,
            TaskRunStatus::Running,
            TaskRunStatus::Succeeded,
        ];
        let ids: Vec<u64> = statuses
            .iter()
            .map(|status| {
                let task = store
                    .create_task(
                        bot,
                        &ScheduledTaskSpec {
                            name: "t".to_owned(),
                            prompt: "p".to_owned(),
                            schedule: Schedule::Manual,
                            enabled: true,
                        },
                        0,
                    )
                    .unwrap();
                store
                    .record_task(bot, task.id, *status, None, None)
                    .unwrap();
                task.id
            })
            .collect();
        store.fail_unfinished_tasks().unwrap();
        let after: Vec<TaskRunStatus> = ids
            .iter()
            .map(|id| store.task(bot, *id).unwrap().last_status)
            .collect();
        assert_eq!(
            after,
            [
                TaskRunStatus::Failed,
                TaskRunStatus::Failed,
                TaskRunStatus::Succeeded
            ]
        );
    }

    #[test]
    fn the_project_folder_persists_through_create_update_and_clear() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut with_folder = spec("pip");
        with_folder.workspace = Some("/repo".to_owned());
        let created = store.create(with_folder.clone()).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.workspace.as_deref(),
            Some("/repo")
        );

        with_folder.workspace = Some("/other".to_owned());
        store.update(created.id, with_folder.clone()).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.workspace.as_deref(),
            Some("/other")
        );

        with_folder.workspace = None;
        store.update(created.id, with_folder).unwrap();
        assert_eq!(store.bot(created.id).unwrap().spec.workspace, None);
    }

    #[test]
    fn peer_avatars_stored_without_eyes_still_decode() {
        let legacy: Avatar =
            serde_json::from_str(r##"{"shape":"mug","color":"#ff6a1a"}"##).unwrap();
        assert_eq!(legacy.eyes, None);
        let winking = Avatar {
            eyes: Some("wink".to_owned()),
            ..legacy
        };
        let stored = serde_json::to_string(&winking).unwrap();
        assert_eq!(serde_json::from_str::<Avatar>(&stored).unwrap(), winking);
    }

    #[test]
    fn a_legacy_database_without_eyes_migrates_and_the_eyes_persist() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-eyes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        let legacy = {
            let store = Store::open(&path).unwrap();
            let id = store.create(spec("Legacy")).unwrap().id;
            store
                .connection()
                .execute_batch("ALTER TABLE bots DROP COLUMN eyes;")
                .unwrap();
            id
        };
        let store = Store::open(&path).unwrap();
        assert!(
            table_columns(&store.connection(), "bots")
                .unwrap()
                .contains(&"eyes".to_owned())
        );
        assert_eq!(store.bot(legacy).unwrap().spec.avatar.eyes, None);

        let mut winking = spec("Winky");
        winking.avatar.eyes = Some("wink".to_owned());
        let created = store.create(winking.clone()).unwrap();
        assert_eq!(store.bot(created.id).unwrap().spec.avatar, winking.avatar);

        winking.avatar.eyes = Some("happy".to_owned());
        store.update(created.id, winking.clone()).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.avatar.eyes.as_deref(),
            Some("happy")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opening_a_database_with_the_removed_settings_and_tables_drops_them_and_keeps_the_bots() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-removed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        let bot = {
            let store = Store::open(&path).unwrap();
            let mut kept = spec("Keeper");
            kept.instructions = "answer in French".to_owned();
            let bot = store.create(kept).unwrap().id;
            store.set_memory(bot, &["likes tea".to_owned()]).unwrap();
            let connection = store.connection();
            connection
                .execute_batch(
                    "ALTER TABLE bots ADD COLUMN answer_prompts TEXT;
                     ALTER TABLE bots ADD COLUMN trust_worker_dirs INTEGER NOT NULL DEFAULT 0;
                     ALTER TABLE scheduled_tasks ADD COLUMN legacy_toolkit TEXT;
                     UPDATE bots SET answer_prompts = '[]', trust_worker_dirs = 1;
                     CREATE TABLE composio_connections (id INTEGER PRIMARY KEY, bot INTEGER, toolkit TEXT);
                     CREATE TABLE local_mcps (bot INTEGER, name TEXT, path TEXT);
                     CREATE TABLE automated_tasks (id INTEGER PRIMARY KEY);",
                )
                .unwrap();
            bot
        };
        let store = Store::open(&path).unwrap();
        {
            let connection = store.connection();
            assert!(
                !table_columns(&connection, "bots")
                    .unwrap()
                    .iter()
                    .any(|column| column == "answer_prompts" || column == "trust_worker_dirs")
            );
            assert!(
                !table_columns(&connection, "scheduled_tasks")
                    .unwrap()
                    .contains(&"legacy_toolkit".to_owned())
            );
            for table in ["composio_connections", "local_mcps", "automated_tasks"] {
                assert!(
                    table_columns(&connection, table).unwrap().is_empty(),
                    "{table}"
                );
            }
        }
        assert_eq!(
            store.bot(bot).unwrap().spec.instructions,
            "answer in French"
        );
        assert_eq!(store.memory(bot).unwrap(), ["likes tea"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deleting_a_bot_removes_its_messages_and_memory() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let kept = store.create(spec("kept")).unwrap();
        let gone = store.create(spec("gone")).unwrap();
        let message = ChatMessage {
            id: 0,
            role: Role::User,
            parts: vec![Part::Text("hi".to_owned())],
            sent_at_ms: 1,
        };
        for bot in [kept.id, gone.id] {
            store.add_message(bot, &message).unwrap();
            store.set_memory(bot, &["likes tea".to_owned()]).unwrap();
        }

        store.delete(gone.id).unwrap();

        assert_eq!(store.bots().unwrap(), vec![kept.clone()]);
        assert_eq!(
            store.history(kept.id, 10).unwrap(),
            vec![ChatMessage { id: 1, ..message }]
        );
        let connection = store.connection();
        let orphans: i64 = connection
            .query_row(
                "SELECT (SELECT count(*) FROM messages WHERE bot = ?1)
                      + (SELECT count(*) FROM memory WHERE bot = ?1)",
                [gone.id.0],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0);
    }

    fn work_spec(title: &str, status: WorkTaskStatus, bot: Option<BotId>) -> WorkTaskSpec {
        WorkTaskSpec {
            title: title.to_owned(),
            description: String::new(),
            status,
            priority: WorkTaskPriority::Medium,
            bot,
            worker: None,
            worker_name: None,
        }
    }

    fn titles(store: &Store, status: WorkTaskStatus) -> Vec<String> {
        store
            .work_tasks(None)
            .unwrap()
            .into_iter()
            .filter(|task| task.spec.status == status)
            .map(|task| task.spec.title)
            .collect()
    }

    #[test]
    fn work_tasks_append_to_their_column_and_moves_renumber_it() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let a = store
            .create_work_task(&work_spec("a", WorkTaskStatus::Backlog, None), 1)
            .unwrap();
        let b = store
            .create_work_task(&work_spec("b", WorkTaskStatus::Backlog, None), 2)
            .unwrap();
        let c = store
            .create_work_task(&work_spec("c", WorkTaskStatus::Review, None), 3)
            .unwrap();
        assert_eq!((a.position, b.position, c.position), (0, 1, 0));
        assert_eq!((b.created_at_ms, b.updated_at_ms), (2, 2));

        let moved = store
            .move_work_task(c.id, WorkTaskStatus::Backlog, 1, 9)
            .unwrap();
        assert_eq!(moved.spec.status, WorkTaskStatus::Backlog);
        assert_eq!((moved.position, moved.updated_at_ms), (1, 9));
        assert_eq!(titles(&store, WorkTaskStatus::Backlog), ["a", "c", "b"]);
        assert!(titles(&store, WorkTaskStatus::Review).is_empty());

        store
            .move_work_task(a.id, WorkTaskStatus::Backlog, 99, 10)
            .unwrap();
        assert_eq!(titles(&store, WorkTaskStatus::Backlog), ["c", "b", "a"]);

        let mut done = store.work_task(b.id).unwrap().spec;
        done.status = WorkTaskStatus::Done;
        done.worker = Some(SessionId(7));
        done.worker_name = Some("builder".to_owned());
        let updated = store.update_work_task(b.id, &done, 11).unwrap();
        assert_eq!(updated.spec, done);
        assert_eq!(updated.position, 0);
        assert_eq!(titles(&store, WorkTaskStatus::Backlog), ["c", "a"]);

        store.delete_work_task(a.id).unwrap();
        assert!(matches!(
            store.delete_work_task(a.id),
            Err(BotsError::Refused(_))
        ));
        assert!(matches!(
            store.move_work_task(a.id, WorkTaskStatus::Done, 0, 12),
            Err(BotsError::Refused(_))
        ));
        assert_eq!(store.work_task_count(None).unwrap(), 2);
        assert!(!store.prune_done_work_task(Some(BotId(5))).unwrap());
        assert!(store.prune_done_work_task(None).unwrap());
        assert_eq!(titles(&store, WorkTaskStatus::Done), Vec::<String>::new());
        assert!(!store.prune_done_work_task(None).unwrap());
        assert_eq!(store.work_task_count(None).unwrap(), 1);
    }

    #[test]
    fn deleting_a_bot_keeps_its_work_tasks_without_an_owner() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let kept = store.create(spec("kept")).unwrap();
        let gone = store.create(spec("gone")).unwrap();
        for (title, bot) in [("mine", kept.id), ("orphan", gone.id)] {
            store
                .create_work_task(&work_spec(title, WorkTaskStatus::InProgress, Some(bot)), 1)
                .unwrap();
        }

        store.delete(gone.id).unwrap();

        let tasks = store.work_tasks(None).unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[1].spec.title, "orphan");
        assert_eq!(tasks[1].spec.bot, None);
        let owned = store.work_tasks(Some(kept.id)).unwrap();
        assert_eq!(owned.len(), 1);
        assert_eq!(owned[0].spec.title, "mine");
    }

    #[test]
    fn a_database_from_before_work_tasks_gets_the_table() {
        let dir = std::env::temp_dir().join(format!(
            "mango-bots-store-work-tasks-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, shape TEXT NOT NULL, color TEXT NOT NULL, provider TEXT NOT NULL, soul TEXT NOT NULL, instructions TEXT NOT NULL);",
                )
                .unwrap();
        }
        let store = Store::open(&path).unwrap();
        assert!(store.work_tasks(None).unwrap().is_empty());
        let created = store
            .create_work_task(&work_spec("first", WorkTaskStatus::Backlog, None), 5)
            .unwrap();
        assert_eq!(store.work_task(created.id).unwrap(), created);
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_database_from_before_folders_gets_them_and_group_rows_go_with_their_group() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-folders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, shape TEXT NOT NULL, color TEXT NOT NULL, provider TEXT NOT NULL, soul TEXT NOT NULL, instructions TEXT NOT NULL);",
                )
                .unwrap();
        }
        let store = Store::open(&path).unwrap();
        let bot = store.create(spec("ada")).unwrap().id;
        let folder = store.create_folder("Ops").unwrap();
        store.move_bot(bot, Some(folder.id)).unwrap();
        assert_eq!(store.bot_folders().unwrap().get(&bot), Some(&folder.id));
        let group = store
            .create_group(&GroupSpec {
                name: "Launch".to_owned(),
                members: vec![GroupMember {
                    bot,
                    reply_without_mention: true,
                }],
            })
            .unwrap();
        let reply = ChatMessage {
            id: 0,
            role: Role::Member {
                bot,
                name: "ada".to_owned(),
                avatar: None,
            },
            parts: vec![Part::Text("hi".to_owned())],
            sent_at_ms: 1,
        };
        let id = store.add_group_message(group.id, &reply).unwrap();
        assert_eq!(
            store.group_messages(group.id, 0, 10).unwrap(),
            [ChatMessage {
                id,
                ..reply.clone()
            }]
        );
        assert!(store.group_messages(group.id, id, 10).unwrap().is_empty());
        store.delete_folder(folder.id).unwrap();
        assert!(store.bot_folders().unwrap().is_empty());
        store.delete_group(group.id).unwrap();
        assert!(matches!(
            store.add_group_message(group.id, &reply),
            Err(BotsError::Refused(_))
        ));
        drop(store);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn agent_reports_persist() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("coordinator")).unwrap();
        let child = SessionId(43);

        let report = ChatMessage {
            id: 0,
            role: Role::Agent {
                session: child,
                name: "sub-worker".to_owned(),
                program: Some("shell".to_owned()),
            },
            parts: vec![Part::Text("PR #7 opened".to_owned())],
            sent_at_ms: 2000,
        };
        let report = stored(&store, bot.id, report);
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![report]);
    }

    #[test]
    fn history_returns_the_last_messages_oldest_first() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("b")).unwrap();
        for sent_at_ms in 1..=3 {
            store
                .add_message(
                    bot.id,
                    &ChatMessage {
                        id: 0,
                        role: Role::Bot,
                        parts: Vec::new(),
                        sent_at_ms,
                    },
                )
                .unwrap();
        }
        let times: Vec<u64> = store
            .history(bot.id, 2)
            .unwrap()
            .iter()
            .map(|message| message.sent_at_ms)
            .collect();
        assert_eq!(times, vec![2, 3]);
    }

    #[test]
    fn opening_a_legacy_database_adds_the_effort_column() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        shape TEXT NOT NULL,
                        color TEXT NOT NULL,
                        provider TEXT NOT NULL,
                        model TEXT,
                        soul TEXT NOT NULL,
                        instructions TEXT NOT NULL
                    );
                    INSERT INTO bots (name, shape, color, provider, model, soul, instructions)
                    VALUES ('legacy', 'mug', '#ff6a1a', 'p', 'm', '', '');",
                )
                .unwrap();
        }
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        assert_eq!(bots.len(), 1);
        assert_eq!(bots[0].spec.name, "legacy");
        assert_eq!(bots[0].spec.effort, None);
        assert_eq!(bots[0].spec.model, None);
        let mut updated = bots[0].spec.clone();
        updated.effort = Some("high".to_owned());
        updated.model = Some("m2".to_owned());
        updated.instructions = "Custom initial instructions".to_owned();
        store.update(bots[0].id, updated).unwrap();
        drop(store);

        let reopened = Store::open(&path).unwrap();
        let persisted = reopened.bot(bots[0].id).unwrap();
        assert_eq!(persisted.spec.effort.as_deref(), Some("high"));
        assert_eq!(persisted.spec.model.as_deref(), Some("m2"));
        assert_eq!(persisted.spec.instructions, "Custom initial instructions");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_migration_clears_only_exact_legacy_defaults_and_folds_custom_reminders_once() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-legacy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        shape TEXT NOT NULL,
                        color TEXT NOT NULL,
                        provider TEXT NOT NULL,
                        model TEXT,
                        soul TEXT NOT NULL,
                        instructions TEXT NOT NULL,
                        turn_reminder TEXT NOT NULL DEFAULT ''
                    );
                    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
                )
                .unwrap();
            let legacy_instructions = LEGACY_DEFAULT_INSTRUCTIONS[0];
            let legacy_reminder = LEGACY_DEFAULT_TURN_REMINDERS[0];
            connection
                .execute(
                    "INSERT INTO bots (name, shape, color, provider, soul, instructions, turn_reminder) VALUES
                        ('exact', 'mug', '#ff6a1a', 'p', '', ?1, ?2),
                        ('edited', 'mug', '#ff6a1a', 'p', '', ?3, 'custom reminder'),
                        ('folded', 'mug', '#ff6a1a', 'p', '', 'Do X.', 'Keep updates under 3 bullets.'),
                        ('nearly', 'mug', '#ff6a1a', 'p', '', ?4, ?2)",
                    params![
                        legacy_instructions,
                        legacy_reminder,
                        format!("{legacy_instructions} "),
                        "You are a Mango bot assisting the owner."
                    ],
                )
                .unwrap();
        }
        let column = |name: &str, column: &str| -> String {
            let connection = Connection::open(&path).unwrap();
            connection
                .query_row(
                    &format!("SELECT {column} FROM bots WHERE name = ?1"),
                    [name],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        let by_name = |name: &str| bots.iter().find(|bot| bot.spec.name == name).unwrap();
        assert_eq!(by_name("exact").spec.instructions, "");
        assert_eq!(column("exact", "turn_reminder"), "");
        assert_eq!(
            by_name("edited").spec.instructions,
            format!(
                "{}\n\nPer-turn reminder from the old bot settings:\ncustom reminder",
                LEGACY_DEFAULT_INSTRUCTIONS[0]
            )
        );
        assert_eq!(column("edited", "turn_reminder"), "");
        assert_eq!(
            by_name("folded").spec.instructions,
            "Do X.\n\nPer-turn reminder from the old bot settings:\nKeep updates under 3 bullets."
        );
        assert_eq!(column("folded", "turn_reminder"), "");
        assert_eq!(
            by_name("nearly").spec.instructions,
            "You are a Mango bot assisting the owner."
        );

        // the migration runs once: a legacy default written after the first open survives
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute(
                    "UPDATE bots SET instructions = ?1 WHERE name = 'nearly'",
                    [LEGACY_DEFAULT_INSTRUCTIONS[0]],
                )
                .unwrap();
        }
        drop(store);
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        let nearly = bots.iter().find(|bot| bot.spec.name == "nearly").unwrap();
        assert_eq!(nearly.spec.instructions, LEGACY_DEFAULT_INSTRUCTIONS[0]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_legacy_defaults_clears_only_exact_matches() {
        let mut legacy = spec("legacy");
        legacy.instructions = LEGACY_DEFAULT_INSTRUCTIONS[1].to_owned();
        normalize_legacy_defaults(&mut legacy);
        assert_eq!(legacy.instructions, "");

        let mut edited = spec("edited");
        edited.instructions = format!("{} Please.", LEGACY_DEFAULT_INSTRUCTIONS[0]);
        let expected = edited.instructions.clone();
        normalize_legacy_defaults(&mut edited);
        assert_eq!(edited.instructions, expected);
    }

    #[test]
    fn stored_call_user_and_show_parts_load_as_generic_tool_calls() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("caller")).unwrap();
        let placeholder = |sent_at_ms| ChatMessage {
            id: 0,
            role: Role::Bot,
            parts: Vec::new(),
            sent_at_ms,
        };
        store.add_message(bot.id, &placeholder(1)).unwrap();
        store.add_message(bot.id, &placeholder(2)).unwrap();
        let legacy = r##"[{"Text":"Calling"},{"Tool":{"call":3,"action":{"CallUser":{"reason":"prod down","opening_line":"Hi"}},"outcome":{"Text":"CallUser ringing"}}},{"Tool":{"call":4,"action":{"Show":{"title":"Plan","content":"# Plan"}},"outcome":null}},{"Tool":{"call":5,"action":"ComposioList","outcome":null}},{"Tool":{"call":6,"action":{"ComposioExecute":{"toolkit":"github","action":"LIST","params_json":"{}"}},"outcome":{"Text":"ok"}}}]"##;
        let text_only = r#"[{"Text":"what is CallUser?"}]"#;
        {
            let connection = store.connection();
            connection
                .execute(
                    "UPDATE messages SET parts = ?1 WHERE sent_at_ms = 1",
                    [legacy],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE messages SET parts = ?1 WHERE sent_at_ms = 2",
                    [text_only],
                )
                .unwrap();
            connection
                .execute(
                    "DELETE FROM meta WHERE key IN ('bots_call_user_parts_rewritten', 'bots_show_parts_rewritten', 'bots_composio_list_parts_rewritten', 'bots_composio_execute_parts_rewritten')",
                    [],
                )
                .unwrap();
            migrate(&connection).unwrap();
        }
        let history = store.history(bot.id, 10).unwrap();
        assert_eq!(
            history[0].parts,
            vec![
                Part::Text("Calling".to_owned()),
                Part::Tool {
                    call: 3,
                    action: Action::ToolCall {
                        name: "call_user".to_owned(),
                        input: r#"{"opening_line":"Hi","reason":"prod down"}"#.to_owned(),
                    },
                    outcome: Some(Outcome::Text("CallUser ringing".to_owned())),
                },
                Part::Tool {
                    call: 4,
                    action: Action::ToolCall {
                        name: "show_artifact".to_owned(),
                        input: r##"{"content":"# Plan","title":"Plan"}"##.to_owned(),
                    },
                    outcome: None,
                },
                Part::Tool {
                    call: 5,
                    action: Action::ToolCall {
                        name: "composio_list".to_owned(),
                        input: "{}".to_owned(),
                    },
                    outcome: None,
                },
                Part::Tool {
                    call: 6,
                    action: Action::ToolCall {
                        name: "composio_execute".to_owned(),
                        input: r#"{"action":"LIST","params_json":"{}","toolkit":"github"}"#
                            .to_owned(),
                    },
                    outcome: Some(Outcome::Text("ok".to_owned())),
                },
            ]
        );
        assert_eq!(
            history[1].parts,
            vec![Part::Text("what is CallUser?".to_owned())]
        );
    }

    #[test]
    fn image_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("vision")).unwrap();
        let png = vec![137, 80, 78, 71, 13, 10, 26, 10];
        let message = ChatMessage {
            id: 0,
            role: Role::User,
            parts: vec![
                Part::Image {
                    mime_type: "image/png".to_owned(),
                    name: Some("shot.png".to_owned()),
                    data: png.clone(),
                },
                Part::Text("Inspect this".to_owned()),
            ],
            sent_at_ms: 42,
        };
        let message = stored(&store, bot.id, message);
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }

    #[test]
    fn video_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("media")).unwrap();
        let message = ChatMessage {
            id: 0,
            role: Role::User,
            parts: vec![
                Part::Video {
                    mime_type: "video/mp4".to_owned(),
                    name: Some("demo.mp4".to_owned()),
                    size: 2048,
                    attachment_id: "1700-1-demo.mp4".to_owned(),
                },
                Part::Text("Analyze this clip".to_owned()),
            ],
            sent_at_ms: 99,
        };
        let message = stored(&store, bot.id, message);
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }

    #[test]
    fn file_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("files")).unwrap();
        let message = ChatMessage {
            id: 0,
            role: Role::User,
            parts: vec![
                Part::File {
                    mime_type: "application/pdf".to_owned(),
                    name: Some("report.pdf".to_owned()),
                    size: 617,
                    attachment_id: "1700-2-report.pdf".to_owned(),
                },
                Part::Text("What does page 1 say?".to_owned()),
            ],
            sent_at_ms: 100,
        };
        let message = stored(&store, bot.id, message);
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }

    #[test]
    fn generative_ui_defaults_on_and_the_choice_persists() {
        let dir = std::env::temp_dir().join(format!("mango-bots-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        let store = Store::open(&path).unwrap();
        assert!(store.settings().unwrap().generative_ui);
        store
            .set_settings(&BotSettings {
                generative_ui: false,
            })
            .unwrap();
        drop(store);
        let reopened = Store::open(&path).unwrap();
        assert!(!reopened.settings().unwrap().generative_ui);
        reopened
            .set_settings(&BotSettings {
                generative_ui: true,
            })
            .unwrap();
        assert!(reopened.settings().unwrap().generative_ui);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_peer_bot_message_keeps_its_sender_avatar_and_compaction_splits_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        let text = |text: &str| vec![mango_protocol::bots::Part::Text(text.to_owned())];
        let peer = ChatMessage {
            id: 0,
            role: Role::PeerBot {
                place: "vps".to_owned(),
                bot: BotId(9),
                name: "Kinal".to_owned(),
                avatar: Some(Avatar {
                    shape: "bolt".to_owned(),
                    color: "#22aa88".to_owned(),
                    eyes: None,
                }),
            },
            parts: text("ping"),
            sent_at_ms: 1,
        };
        let compaction = ChatMessage {
            id: 0,
            role: Role::Compaction,
            parts: text("Compacted 1 messages after inactivity"),
            sent_at_ms: 2,
        };
        let owner = ChatMessage {
            id: 0,
            role: Role::User,
            parts: text("hi"),
            sent_at_ms: 3,
        };
        let [peer, compaction, owner] =
            [peer, compaction, owner].map(|message| stored(&store, bot, message));
        assert_eq!(
            store.history(bot, 10).unwrap(),
            vec![peer, compaction.clone(), owner.clone()]
        );
        assert_eq!(
            store.uncompacted(bot).unwrap(),
            (Some(compaction), vec![owner])
        );
    }

    #[test]
    fn visible_history_keeps_the_rows_before_the_latest_compaction_and_everything_after() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        let other = store.create(spec("pop")).unwrap().id;
        let message = |role: Role, text: &str, sent_at_ms: u64| ChatMessage {
            id: 0,
            role,
            parts: vec![mango_protocol::bots::Part::Text(text.to_owned())],
            sent_at_ms,
        };
        let before = message(Role::User, "before", 1);
        let first = message(Role::Compaction, "first", 2);
        let between = message(Role::Bot, "between", 3);
        let latest = message(Role::Compaction, "latest", 4);
        let after = message(Role::User, "after", 5);
        let untouched = message(Role::User, "other bot", 6);
        assert!(store.visible_history(bot, 10).unwrap().is_empty());
        let [before, first, between] =
            [before, first, between].map(|entry| stored(&store, bot, entry));
        assert_eq!(
            store.visible_history(bot, 10).unwrap(),
            vec![before.clone(), first.clone(), between.clone()]
        );
        let [latest, after] = [latest, after].map(|entry| stored(&store, bot, entry));
        stored(&store, other, untouched);
        assert_eq!(
            store.visible_history(bot, 10).unwrap(),
            vec![
                before.clone(),
                first.clone(),
                between.clone(),
                latest.clone(),
                after.clone()
            ]
        );
        assert_eq!(store.visible_history(bot, 1).unwrap(), vec![after.clone()]);
        assert_eq!(
            store.history(bot, 10).unwrap(),
            vec![before, first, between, latest, after]
        );
    }

    fn note(store: &Store, bot: BotId, role: Role, text: &str) -> ChatMessage {
        stored(
            store,
            bot,
            ChatMessage {
                id: 0,
                role,
                parts: vec![Part::Text(text.to_owned())],
                sent_at_ms: 1,
            },
        )
    }

    fn texts(messages: &[ChatMessage]) -> Vec<String> {
        messages
            .iter()
            .map(|message| match &message.parts[..] {
                [Part::Text(text)] => text.clone(),
                other => panic!("expected one text part, got {other:?}"),
            })
            .collect()
    }

    #[test]
    fn side_rows_reload_with_their_roles_cannot_be_edited_and_go_with_an_earlier_rewind() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        let first = note(&store, bot, Role::User, "build it");
        let asked = note(&store, bot, Role::SideAsk, "how is it going?");
        let answered = note(&store, bot, Role::SideReply, "Almost there.");
        note(&store, bot, Role::Bot, "built");
        let reloaded = store.visible_history(bot, 100).unwrap();
        assert_eq!(reloaded[1], asked);
        assert_eq!(reloaded[2], answered);
        for side in [&asked, &answered] {
            assert!(matches!(
                store.editable_parts(bot, side.id),
                Err(BotsError::Refused(_))
            ));
        }
        store.rewind_user_message(bot, first.id).unwrap();
        assert!(store.visible_history(bot, 100).unwrap().is_empty());
    }

    #[test]
    fn a_compaction_keeps_only_the_last_ten_rows_before_it_visible() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        for number in 1..=12 {
            note(&store, bot, Role::User, &format!("m{number}"));
        }
        note(&store, bot, Role::Compaction, "summary");
        note(&store, bot, Role::User, "after");
        let visible = texts(&store.visible_history(bot, 100).unwrap());
        assert_eq!(visible.len(), 12);
        assert_eq!(visible[0], "m3");
        assert_eq!(visible[9], "m12");
        assert_eq!(visible[10..], ["summary", "after"]);
        assert_eq!(
            texts(&store.visible_history(bot, 3).unwrap()),
            ["m12", "summary", "after"]
        );
        assert_eq!(store.history(bot, 100).unwrap().len(), 14);
    }

    #[test]
    fn a_clear_hides_every_earlier_row_and_stops_the_rows_kept_before_a_compaction() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        for number in 1..=4 {
            note(&store, bot, Role::User, &format!("old{number}"));
        }
        note(&store, bot, Role::Compaction, "old summary");
        note(&store, bot, Role::User, "pre-clear");
        note(&store, bot, Role::Clear, "cleared");
        assert_eq!(
            texts(&store.visible_history(bot, 100).unwrap()),
            ["cleared"]
        );
        note(&store, bot, Role::User, "a");
        note(&store, bot, Role::Bot, "b");
        assert_eq!(
            texts(&store.visible_history(bot, 100).unwrap()),
            ["cleared", "a", "b"]
        );
        note(&store, bot, Role::Compaction, "new summary");
        note(&store, bot, Role::User, "c");
        assert_eq!(
            texts(&store.visible_history(bot, 100).unwrap()),
            ["a", "b", "new summary", "c"]
        );
        note(&store, bot, Role::Clear, "cleared again");
        assert_eq!(
            texts(&store.visible_history(bot, 100).unwrap()),
            ["cleared again"]
        );
    }

    #[test]
    fn a_clear_resets_the_summary_chain_and_blocks_edits_up_to_it() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        note(&store, bot, Role::User, "old");
        let summary = note(&store, bot, Role::Compaction, "old summary");
        let before_clear = note(&store, bot, Role::User, "before the clear");
        assert_eq!(store.uncompacted(bot).unwrap().0, Some(summary));
        let clear = note(&store, bot, Role::Clear, "cleared");
        let (previous, after) = store.uncompacted(bot).unwrap();
        assert_eq!((previous, after.len()), (None, 0));
        let user = note(&store, bot, Role::User, "fresh");
        let (previous, after) = store.uncompacted(bot).unwrap();
        assert_eq!((previous, texts(&after)), (None, vec!["fresh".to_owned()]));
        for id in [before_clear.id, clear.id] {
            assert!(matches!(
                store.editable_parts(bot, id),
                Err(BotsError::Refused(_))
            ));
        }
        assert_eq!(store.editable_parts(bot, user.id).unwrap(), user.parts);
        let compaction = note(&store, bot, Role::Compaction, "new summary");
        assert_eq!(store.uncompacted(bot).unwrap().0, Some(compaction));
    }

    fn file_message(role: Role, text: &str, attachment: Option<&str>) -> ChatMessage {
        let mut parts: Vec<Part> = attachment
            .map(|attachment_id| Part::File {
                mime_type: "text/plain".to_owned(),
                name: None,
                size: 1,
                attachment_id: attachment_id.to_owned(),
            })
            .into_iter()
            .collect();
        parts.push(Part::Text(text.to_owned()));
        ChatMessage {
            id: 0,
            role,
            parts,
            sent_at_ms: 1,
        }
    }

    #[test]
    fn add_message_returns_the_row_id_that_history_reports() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("ids")).unwrap().id;
        let first = stored(&store, bot, file_message(Role::User, "one", None));
        let second = stored(&store, bot, file_message(Role::Bot, "two", None));
        assert!(second.id > first.id);
        assert_eq!(store.history(bot, 10).unwrap(), vec![first, second]);
    }

    #[test]
    fn rewinding_deletes_the_message_and_everything_after_it_and_lists_orphaned_files() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("rewind")).unwrap().id;
        let other = store.create(spec("other")).unwrap().id;
        let earlier = stored(
            &store,
            bot,
            file_message(Role::User, "earlier", Some("old.txt")),
        );
        let target = stored(
            &store,
            bot,
            file_message(Role::User, "target", Some("kept.txt")),
        );
        stored(
            &store,
            bot,
            file_message(Role::Bot, "reply", Some("made.txt")),
        );
        stored(
            &store,
            bot,
            file_message(Role::User, "later", Some("later.txt")),
        );
        let untouched = stored(&store, other, file_message(Role::User, "elsewhere", None));

        assert_eq!(store.editable_parts(bot, target.id).unwrap(), target.parts);
        let mut orphaned = store.rewind_user_message(bot, target.id).unwrap();
        orphaned.sort();

        assert_eq!(orphaned, ["later.txt", "made.txt"]);
        assert_eq!(store.history(bot, 10).unwrap(), vec![earlier]);
        assert_eq!(store.history(other, 10).unwrap(), vec![untouched]);
    }

    #[test]
    fn rewinding_keeps_files_that_an_earlier_message_still_references() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("shared")).unwrap().id;
        stored(
            &store,
            bot,
            file_message(Role::User, "first", Some("shared.txt")),
        );
        let target = stored(&store, bot, file_message(Role::User, "target", None));
        stored(
            &store,
            bot,
            file_message(Role::User, "later", Some("shared.txt")),
        );
        assert!(
            store
                .rewind_user_message(bot, target.id)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn only_user_messages_after_the_latest_compaction_can_be_rewound() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("guarded")).unwrap().id;
        let old = stored(&store, bot, file_message(Role::User, "old", None));
        let reply = stored(&store, bot, file_message(Role::Bot, "reply", None));
        let boundary = stored(&store, bot, file_message(Role::Compaction, "summary", None));
        let fresh = stored(&store, bot, file_message(Role::User, "fresh", None));
        for id in [old.id, reply.id, boundary.id, fresh.id + 100] {
            assert!(matches!(
                store.rewind_user_message(bot, id),
                Err(BotsError::Refused(_))
            ));
        }
        assert!(matches!(
            store.rewind_user_message(BotId(bot.0 + 1), fresh.id),
            Err(BotsError::Refused(_))
        ));
        assert_eq!(store.history(bot, 10).unwrap().len(), 4);
        store.rewind_user_message(bot, fresh.id).unwrap();
        assert_eq!(store.history(bot, 10).unwrap().len(), 3);
    }
}
