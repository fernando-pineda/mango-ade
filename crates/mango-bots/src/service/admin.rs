use std::sync::Arc;

use mango_protocol::bots::{
    Avatar, Bot, BotEvent, BotId, BotSpec, BotsError, BotsResponse, Folder, FolderId, Group,
    GroupId, GroupMember, GroupSpec,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Host, MAX_TEXT_BYTES, Shared, describe, prepare_spec};
use crate::providers;

pub(crate) const ADMIN_TOOLS: &[&str] = &["manage_bot", "manage_folder", "manage_group"];

const DEFAULT_COLOR: &str = "#ff9d4a";
const ROOT: &str = "root";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AvatarInput {
    shape: Option<String>,
    color: Option<String>,
    eyes: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BotInput {
    action: String,
    bot: Option<Value>,
    name: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    soul: Option<String>,
    instructions: Option<String>,
    workspace: Option<String>,
    extra_args: Option<String>,
    orchestrate: Option<bool>,
    notifications: Option<bool>,
    avatar: Option<AvatarInput>,
    folder: Option<Value>,
    text: Option<String>,
    index: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FolderInput {
    action: String,
    folder: Option<Value>,
    name: Option<String>,
    bot: Option<Value>,
    group: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MemberInput {
    bot: Value,
    #[serde(default)]
    reply_without_mention: bool,
    #[serde(default)]
    supervise_agents: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupInput {
    action: String,
    group: Option<Value>,
    name: Option<String>,
    members: Option<Vec<MemberInput>>,
    add_members: Option<Vec<MemberInput>>,
    remove_members: Option<Vec<Value>>,
    folder: Option<Value>,
}

fn parse<T: for<'de> Deserialize<'de>>(tool: &str, input: &str) -> Result<T, String> {
    serde_json::from_str(if input.trim().is_empty() { "{}" } else { input })
        .map_err(|error| format!("invalid {tool} input: {error}"))
}

fn local_id(value: &Value, place: &str, kind: &str) -> Result<u64, String> {
    let text = match value {
        Value::Number(number) => {
            return number
                .as_u64()
                .ok_or_else(|| format!("{number} is not a {kind} id"));
        }
        Value::String(text) => text.trim(),
        other => return Err(format!("{other} is not a {kind} id")),
    };
    let (named, id) = match text.rsplit_once(':') {
        Some((named, id)) => (Some(named.trim()), id),
        None => (None, text),
    };
    if named.is_some_and(|named| {
        !named.eq_ignore_ascii_case(place) && !named.eq_ignore_ascii_case("local")
    }) {
        return Err(format!(
            "{kind} {text} is on another machine; these tools only change this machine ({place})"
        ));
    }
    id.trim()
        .parse()
        .map_err(|_| format!("{text} is not a {kind} id; use place:id or the numeric id"))
}

fn required<'a, T>(value: Option<&'a T>, field: &str, action: &str) -> Result<&'a T, String> {
    value.ok_or_else(|| format!("{action} needs {field}"))
}

fn nonempty(text: &str, field: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err(format!("{field} is too long"));
    }
    Ok(text.to_owned())
}

fn folder_json(folder: Option<&Folder>) -> (Value, Value) {
    folder.map_or((Value::Null, Value::Null), |folder| {
        (json!(folder.id.0), json!(folder.name))
    })
}

impl<H: Host> Shared<H> {
    pub(super) async fn admin_tool(
        self: Arc<Self>,
        caller: BotId,
        name: String,
        input: String,
    ) -> Result<String, String> {
        let provider = self
            .store
            .bot(caller)
            .map_err(|error| describe(&error))?
            .spec
            .provider;
        if providers::load(&self.config.providers_file)
            .iter()
            .any(|known| known.id == provider && known.restricted)
        {
            return Err(format!(
                "agents on the restricted provider {provider} cannot manage agents, folders or group chats"
            ));
        }
        let place = self.host.place_name().await;
        let done = match name.as_str() {
            "manage_bot" => self.manage_bot(caller, &place, parse(&name, &input)?).await,
            "manage_folder" => self.manage_folder(&place, parse(&name, &input)?),
            "manage_group" => self.manage_group(&place, parse(&name, &input)?).await,
            other => Err(format!("unknown admin tool {other}")),
        }?;
        Ok(done.to_string())
    }

    fn bot_target(&self, value: Option<&Value>, caller: BotId, place: &str) -> Result<Bot, String> {
        let id = value.map_or(Ok(caller.0), |value| local_id(value, place, "agent"))?;
        self.store.bot(BotId(id)).map_err(|error| describe(&error))
    }

    fn folder_target(&self, value: &Value, place: &str) -> Result<Option<Folder>, String> {
        if value
            .as_str()
            .is_some_and(|text| text.trim().eq_ignore_ascii_case(ROOT))
        {
            return Ok(None);
        }
        let id = FolderId(local_id(value, place, "folder")?);
        self.store
            .folders()
            .map_err(|error| describe(&error))?
            .into_iter()
            .find(|folder| folder.id == id)
            .map(Some)
            .ok_or_else(|| format!("folder {} does not exist; folders from the bots tool", id.0))
    }

    fn group_target(&self, value: &Value, place: &str) -> Result<Group, String> {
        let id = GroupId(local_id(value, place, "group")?);
        self.store.group(id).map_err(|error| describe(&error))
    }

    fn bot_json(&self, bot: &Bot, place: &str) -> Result<Value, String> {
        let folders = self.store.folders().map_err(|error| describe(&error))?;
        let placed = self.store.bot_folders().map_err(|error| describe(&error))?;
        let folder = placed
            .get(&bot.id)
            .and_then(|id| folders.iter().find(|folder| folder.id == *id));
        let (folder_id, folder_name) = folder_json(folder);
        Ok(json!({
            "id": bot.id.0,
            "target": format!("{place}:{}", bot.id.0),
            "name": bot.spec.name,
            "provider": bot.spec.provider,
            "model": bot.spec.model,
            "effort": bot.spec.effort,
            "workspace": bot.spec.workspace,
            "orchestrate": bot.spec.orchestrate,
            "notifications": bot.spec.notifications,
            "folder_id": folder_id,
            "folder_name": folder_name,
        }))
    }

    fn group_json(&self, group: &Group, place: &str) -> Result<Value, String> {
        let folders = self.store.folders().map_err(|error| describe(&error))?;
        let (folder_id, folder_name) = folder_json(
            group
                .folder
                .and_then(|id| folders.iter().find(|folder| folder.id == id)),
        );
        let members: Vec<Value> = group
            .spec
            .members
            .iter()
            .map(|member| {
                json!({
                    "id": member.bot.0,
                    "name": self.store.bot(member.bot).ok().map(|bot| bot.spec.name),
                    "reply_without_mention": member.reply_without_mention,
                    "supervise_agents": member.supervise_agents,
                })
            })
            .collect();
        Ok(json!({
            "id": group.id.0,
            "target": format!("{place}:{}", group.id.0),
            "name": group.spec.name,
            "folder_id": folder_id,
            "folder_name": folder_name,
            "members": members,
        }))
    }

    fn check_provider(&self, provider: &str) -> Result<(), String> {
        let known = providers::load(&self.config.providers_file);
        if known.iter().any(|known| known.id == provider) {
            return Ok(());
        }
        let ids: Vec<&str> = known.iter().map(|known| known.id.as_str()).collect();
        Err(format!(
            "unknown provider {provider}; use one of: {}",
            ids.join(", ")
        ))
    }

    fn checked_spec(&self, mut spec: BotSpec) -> Result<BotSpec, String> {
        self.check_provider(&spec.provider)?;
        prepare_spec(&mut spec).map_err(|error| describe(&error))?;
        self.check_extra_args(&spec)
            .map_err(|error| describe(&error))?;
        Ok(spec)
    }

    async fn manage_bot(
        &self,
        caller: BotId,
        place: &str,
        input: BotInput,
    ) -> Result<Value, String> {
        let action = input.action.as_str();
        match action {
            "create" => {
                let name = nonempty(required(input.name.as_ref(), "name", action)?, "name")?;
                let provider = required(input.provider.as_ref(), "provider", action)?
                    .trim()
                    .to_owned();
                let folder = input
                    .folder
                    .as_ref()
                    .map(|folder| self.folder_target(folder, place))
                    .transpose()?
                    .flatten();
                let avatar = input.avatar.unwrap_or(AvatarInput {
                    shape: None,
                    color: None,
                    eyes: None,
                });
                let spec = self.checked_spec(BotSpec {
                    avatar: Avatar {
                        shape: avatar.shape.unwrap_or_else(|| name.clone()),
                        color: avatar.color.unwrap_or_else(|| DEFAULT_COLOR.to_owned()),
                        eyes: avatar.eyes,
                    },
                    name,
                    provider,
                    model: input.model,
                    effort: input.effort,
                    soul: input.soul.unwrap_or_default(),
                    instructions: input.instructions.unwrap_or_default(),
                    workspace: input.workspace,
                    extra_args: input.extra_args.unwrap_or_default(),
                    orchestrate: input.orchestrate.unwrap_or(true),
                    notifications: input.notifications.unwrap_or(true),
                })?;
                let created = self.store.create(spec).map_err(|error| describe(&error))?;
                if let Some(folder) = folder {
                    self.store
                        .move_bot(created.id, Some(folder.id))
                        .map_err(|error| describe(&error))?;
                }
                self.publish(BotEvent::OrganizationChanged);
                Ok(json!({ "created": self.bot_json(&created, place)? }))
            }
            "update" => {
                let target = self.bot_target(input.bot.as_ref(), caller, place)?;
                let folder = input
                    .folder
                    .as_ref()
                    .map(|folder| self.folder_target(folder, place))
                    .transpose()?;
                let stored = target.spec.clone();
                let mut spec = stored.clone();
                if let Some(name) = &input.name {
                    spec.name = nonempty(name, "name")?;
                }
                if let Some(provider) = &input.provider {
                    spec.provider = provider.trim().to_owned();
                }
                if let Some(soul) = input.soul {
                    spec.soul = soul;
                }
                if let Some(instructions) = input.instructions {
                    spec.instructions = instructions;
                }
                if let Some(workspace) = input.workspace {
                    spec.workspace = Some(workspace);
                }
                if let Some(extra_args) = input.extra_args {
                    spec.extra_args = extra_args;
                }
                if let Some(orchestrate) = input.orchestrate {
                    spec.orchestrate = orchestrate;
                }
                if let Some(notifications) = input.notifications {
                    spec.notifications = notifications;
                }
                if let Some(avatar) = input.avatar {
                    spec.avatar = Avatar {
                        shape: avatar.shape.unwrap_or(spec.avatar.shape),
                        color: avatar.color.unwrap_or(spec.avatar.color),
                        eyes: avatar.eyes.or(spec.avatar.eyes),
                    };
                }
                let rebuilt =
                    stored.provider != spec.provider || stored.extra_args != spec.extra_args;
                spec.model = input.model.or(if rebuilt { None } else { stored.model });
                spec.effort = input.effort.or(if rebuilt { None } else { stored.effort });
                let spec = self.checked_spec(spec)?;
                let updated = self
                    .store
                    .update(target.id, spec)
                    .map_err(|error| describe(&error))?;
                if let Some(folder) = folder {
                    self.store
                        .move_bot(target.id, folder.map(|folder| folder.id))
                        .map_err(|error| describe(&error))?;
                }
                if let Some(state) = self.live().bots.get_mut(&target.id) {
                    state.options = None;
                }
                self.refresh_runtime(target.id)
                    .map_err(|error| describe(&error))?;
                self.publish(BotEvent::OrganizationChanged);
                Ok(json!({ "updated": self.bot_json(&updated, place)? }))
            }
            "delete" => {
                let target = self.bot_target(
                    Some(required(input.bot.as_ref(), "bot", action)?),
                    caller,
                    place,
                )?;
                if target.id == caller {
                    return Err("an agent cannot delete itself".to_owned());
                }
                self.delete(target.id)
                    .await
                    .map_err(|error| describe(&error))?;
                self.publish(BotEvent::OrganizationChanged);
                Ok(json!({ "deleted": { "id": target.id.0, "name": target.spec.name } }))
            }
            "add_memory" | "update_memory" | "delete_memory" => {
                let target = self.bot_target(input.bot.as_ref(), caller, place)?;
                let mut memory = self
                    .store
                    .memory(target.id)
                    .map_err(|error| describe(&error))?;
                let position = |index: Option<usize>| {
                    let index = index.ok_or_else(|| format!("{action} needs index"))?;
                    (1..=memory.len())
                        .contains(&index)
                        .then(|| index - 1)
                        .ok_or_else(|| {
                            format!(
                                "memory item {index} does not exist; {} has {} items",
                                target.spec.name,
                                memory.len()
                            )
                        })
                };
                match action {
                    "add_memory" => {
                        let text =
                            nonempty(required(input.text.as_ref(), "text", action)?, "text")?;
                        memory.push(text);
                    }
                    "update_memory" => {
                        let index = position(input.index)?;
                        memory[index] =
                            nonempty(required(input.text.as_ref(), "text", action)?, "text")?;
                    }
                    _ => {
                        let index = position(input.index)?;
                        memory.remove(index);
                    }
                }
                self.store
                    .set_memory(target.id, &memory)
                    .map_err(|error| describe(&error))?;
                Ok(json!({ "bot": target.id.0, "name": target.spec.name, "memory": memory }))
            }
            other => Err(format!(
                "unknown manage_bot action {other}; use create, update, delete, add_memory, update_memory or delete_memory"
            )),
        }
    }

    fn manage_folder(&self, place: &str, input: FolderInput) -> Result<Value, String> {
        let action = input.action.as_str();
        let refused = |error: BotsError| describe(&error);
        let folder = |value: Option<&Value>| -> Result<Option<Folder>, String> {
            self.folder_target(required(value, "folder", action)?, place)
        };
        let existing = |value: Option<&Value>| -> Result<Folder, String> {
            folder(value)?.ok_or_else(|| format!("{action} needs a folder id, not root"))
        };
        match action {
            "create" => match self
                .create_folder(required(input.name.as_ref(), "name", action)?)
                .map_err(refused)?
            {
                BotsResponse::Folder(created) => {
                    Ok(json!({ "created": { "id": created.id.0, "name": created.name } }))
                }
                other => Err(format!("unexpected answer {other:?}")),
            },
            "rename" => {
                let target = existing(input.folder.as_ref())?;
                match self
                    .rename_folder(target.id, required(input.name.as_ref(), "name", action)?)
                    .map_err(refused)?
                {
                    BotsResponse::Folder(renamed) => {
                        Ok(json!({ "renamed": { "id": renamed.id.0, "name": renamed.name } }))
                    }
                    other => Err(format!("unexpected answer {other:?}")),
                }
            }
            "delete" => {
                let target = existing(input.folder.as_ref())?;
                self.delete_folder(target.id).map_err(refused)?;
                Ok(json!({
                    "deleted": { "id": target.id.0, "name": target.name },
                    "note": "its agents and groups moved back to the root",
                }))
            }
            "move_bot" => {
                let target = folder(input.folder.as_ref())?;
                let bot = self
                    .store
                    .bot(BotId(local_id(
                        required(input.bot.as_ref(), "bot", action)?,
                        place,
                        "agent",
                    )?))
                    .map_err(refused)?;
                self.move_bot(bot.id, target.as_ref().map(|folder| folder.id))
                    .map_err(refused)?;
                Ok(json!({ "moved": self.bot_json(&bot, place)? }))
            }
            "move_group" => {
                let target = folder(input.folder.as_ref())?;
                let group =
                    self.group_target(required(input.group.as_ref(), "group", action)?, place)?;
                self.move_group(group.id, target.as_ref().map(|folder| folder.id))
                    .map_err(refused)?;
                let moved = self.store.group(group.id).map_err(refused)?;
                Ok(json!({ "moved": self.group_json(&moved, place)? }))
            }
            other => Err(format!(
                "unknown manage_folder action {other}; use create, rename, delete, move_bot or move_group"
            )),
        }
    }

    fn members(&self, place: &str, members: Vec<MemberInput>) -> Result<Vec<GroupMember>, String> {
        members
            .into_iter()
            .map(|member| {
                let bot = BotId(local_id(&member.bot, place, "agent")?);
                self.store.bot(bot).map_err(|error| describe(&error))?;
                Ok(GroupMember {
                    bot,
                    reply_without_mention: member.reply_without_mention,
                    supervise_agents: member.supervise_agents,
                })
            })
            .collect()
    }

    async fn manage_group(&self, place: &str, input: GroupInput) -> Result<Value, String> {
        let action = input.action.as_str();
        let refused = |error: BotsError| describe(&error);
        let created_or_updated = |response: BotsResponse| match response {
            BotsResponse::Group(group) => Ok(group),
            other => Err(format!("unexpected answer {other:?}")),
        };
        match action {
            "create" => {
                let folder = input
                    .folder
                    .as_ref()
                    .map(|folder| self.folder_target(folder, place))
                    .transpose()?
                    .flatten();
                let spec = GroupSpec {
                    name: required(input.name.as_ref(), "name", action)?.clone(),
                    members: self.members(
                        place,
                        input
                            .members
                            .ok_or_else(|| format!("{action} needs members"))?,
                    )?,
                };
                let group = created_or_updated(self.create_group(spec).map_err(refused)?)?;
                if let Some(folder) = folder {
                    self.move_group(group.id, Some(folder.id))
                        .map_err(refused)?;
                }
                let group = self.store.group(group.id).map_err(refused)?;
                Ok(json!({ "created": self.group_json(&group, place)? }))
            }
            "update" => {
                let group =
                    self.group_target(required(input.group.as_ref(), "group", action)?, place)?;
                let folder = input
                    .folder
                    .as_ref()
                    .map(|folder| self.folder_target(folder, place))
                    .transpose()?;
                let mut members = match input.members {
                    Some(members) => self.members(place, members)?,
                    None => group.spec.members.clone(),
                };
                for added in self.members(place, input.add_members.unwrap_or_default())? {
                    match members.iter_mut().find(|member| member.bot == added.bot) {
                        Some(member) => *member = added,
                        None => members.push(added),
                    }
                }
                for removed in input.remove_members.unwrap_or_default() {
                    let removed = BotId(local_id(&removed, place, "agent")?);
                    members.retain(|member| member.bot != removed);
                }
                let spec = GroupSpec {
                    name: input.name.unwrap_or(group.spec.name),
                    members,
                };
                created_or_updated(self.update_group(group.id, spec).map_err(refused)?)?;
                if let Some(folder) = folder {
                    self.move_group(group.id, folder.map(|folder| folder.id))
                        .map_err(refused)?;
                }
                let group = self.store.group(group.id).map_err(refused)?;
                Ok(json!({ "updated": self.group_json(&group, place)? }))
            }
            "delete" => {
                let group =
                    self.group_target(required(input.group.as_ref(), "group", action)?, place)?;
                self.delete_group(group.id).await.map_err(refused)?;
                Ok(json!({ "deleted": { "id": group.id.0, "name": group.spec.name } }))
            }
            other => Err(format!(
                "unknown manage_group action {other}; use create, update or delete"
            )),
        }
    }
}
