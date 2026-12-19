use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Instant;

use futures_util::future::join_all;
use mango_daemon::EventSink;
use mango_protocol::bots::{
    Bot, BotEvent, BotId, Bots, BotsError, BotsResponse, ChatMessage, FolderId, Group, GroupId,
    GroupSpec, ListedGroup, Part, Role,
};
use mango_protocol::session::SessionId;

use super::{
    Attached, Host, IDLE_STOP, Live, ReplyError, Running, STOP_GRACE, Shared, Turn, describe,
    forward_events, now_ms, validate_message_input,
};
use crate::context;
use crate::groups::{
    self, AGENT_ROUND_REFILL, HOP_NOTICE, MAX_AGENT_DEPTH, MAX_AGENT_ROUNDS_BETWEEN_OWNER_MSGS,
    MAX_PAIR_HANDOFFS_PER_USER_MSG,
};

const MAX_NAME_BYTES: usize = 128;
const HISTORY_LIMIT: u32 = 100;
const NEW_MESSAGES_LIMIT: u32 = 200;

#[derive(Default)]
pub(super) struct GroupState {
    members: HashMap<BotId, MemberState>,
    reached: u32,
    paused: bool,
    capped: bool,
    epoch: u64,
    turns: HashMap<BotId, u32>,
    pairs: HashMap<(u64, u64), u32>,
    pending: HashMap<BotId, (BotId, u32)>,
    agent_rounds: u32,
    agent_round_at: Option<Instant>,
}

type Wake = (BotId, (BotId, u32), bool);

impl GroupState {
    fn new_round(&mut self) {
        self.reached = 0;
        self.paused = false;
        self.capped = false;
        self.turns.clear();
        self.pairs.clear();
    }

    fn pause(&mut self) {
        self.paused = true;
        self.capped = true;
        self.pending.clear();
    }

    fn depth(&self, bot: BotId) -> u32 {
        self.members.get(&bot).map_or(0, |member| {
            member.by.map_or(member.floor, |(_, depth)| depth)
        })
    }

    fn turns_left(&self, spec: &GroupSpec, bot: BotId) -> bool {
        self.turns.get(&bot).copied().unwrap_or(0) < groups::turn_cap(spec, bot)
    }

    fn owner_round(&mut self) {
        self.new_round();
        self.agent_rounds = 0;
        self.agent_round_at = None;
    }

    fn agent_round(&mut self) -> bool {
        if self
            .agent_round_at
            .is_none_or(|at| at.elapsed() >= AGENT_ROUND_REFILL)
        {
            self.agent_rounds = 0;
        }
        if self.agent_rounds < MAX_AGENT_ROUNDS_BETWEEN_OWNER_MSGS {
            self.agent_rounds += 1;
            self.agent_round_at = Some(Instant::now());
            self.new_round();
            return true;
        }
        false
    }

    fn admit(
        &mut self,
        spec: &GroupSpec,
        from: BotId,
        depth: u32,
        targets: Vec<BotId>,
    ) -> (Vec<Wake>, bool) {
        let next = depth + 1;
        let mut admitted = Vec::new();
        let mut blocked = false;
        for target in targets {
            let pair = (from.0.min(target.0), from.0.max(target.0));
            let allowed = !self.paused
                && next <= MAX_AGENT_DEPTH
                && self.turns_left(spec, target)
                && self.pairs.get(&pair).copied().unwrap_or(0) < MAX_PAIR_HANDOFFS_PER_USER_MSG;
            if allowed {
                *self.pairs.entry(pair).or_default() += 1;
                self.reached = self.reached.max(next);
                self.pending.remove(&target);
                admitted.push((target, (from, next), false));
            } else {
                blocked = true;
            }
        }
        (admitted, blocked)
    }

    fn supervise(&mut self, spec: &GroupSpec, from: BotId, depth: u32, mentioned: &[BotId]) {
        for supervisor in groups::supervisors(spec, from, mentioned) {
            let pending = self.pending.entry(supervisor).or_insert((from, depth + 1));
            if depth + 1 >= pending.1 {
                *pending = (from, depth + 1);
            }
        }
    }

    fn settle(&mut self, spec: &GroupSpec) -> (Vec<Wake>, bool) {
        let ready: Vec<BotId> = self
            .pending
            .keys()
            .filter(|supervisor| {
                !self
                    .members
                    .iter()
                    .any(|(bot, member)| bot != *supervisor && member.turn.is_some())
            })
            .copied()
            .collect();
        let mut admitted = Vec::new();
        let mut blocked = false;
        for supervisor in ready {
            let Some((from, depth)) = self.pending.remove(&supervisor) else {
                continue;
            };
            if !self.paused && depth <= MAX_AGENT_DEPTH && self.turns_left(spec, supervisor) {
                self.reached = self.reached.max(depth);
                admitted.push((supervisor, (from, depth), true));
            } else {
                blocked = true;
            }
        }
        (admitted, blocked)
    }
}

#[derive(Default)]
struct MemberState {
    agent: Option<Running>,
    turn: Option<Arc<Turn>>,
    again: bool,
    by: Option<(BotId, u32)>,
    floor: u32,
    supervised: bool,
    reports: Vec<ChatMessage>,
    inflight: Vec<ChatMessage>,
    seen: u64,
    idle: u64,
    refresh: bool,
}

pub(super) fn forget_key(live: &mut Live, key: &str) {
    live.keys.remove(key);
    live.group_keys.remove(key);
}

pub(super) fn group_turn(live: &Live, key: &str) -> Option<Option<Arc<Turn>>> {
    let (group, bot) = live.group_keys.get(key)?;
    Some(
        live.groups
            .get(group)
            .and_then(|state| state.members.get(bot))
            .and_then(|member| member.turn.clone()),
    )
}

pub(super) fn turn_events(live: &Live) -> Vec<BotEvent> {
    live.groups
        .iter()
        .flat_map(|(group, state)| {
            state
                .members
                .iter()
                .filter(|(_, member)| member.turn.is_some())
                .map(|(bot, _)| BotEvent::GroupTurn {
                    group: *group,
                    bot: *bot,
                    replying: true,
                })
        })
        .collect()
}

fn replying(live: &Live, group: GroupId) -> Vec<BotId> {
    let mut bots: Vec<BotId> = live
        .groups
        .get(&group)
        .map(|state| {
            state
                .members
                .iter()
                .filter(|(_, member)| member.turn.is_some())
                .map(|(bot, _)| *bot)
                .collect()
        })
        .unwrap_or_default();
    bots.sort_by_key(|bot| bot.0);
    bots
}

fn display_name(name: &str) -> Result<String, BotsError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(BotsError::Refused("give it a name".to_owned()));
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(BotsError::Refused(format!(
            "keep the name under {MAX_NAME_BYTES} bytes"
        )));
    }
    Ok(name.to_owned())
}

fn checked(spec: GroupSpec) -> Result<GroupSpec, BotsError> {
    let name = display_name(&spec.name)?;
    if spec.members.is_empty() {
        return Err(BotsError::Refused("add at least one agent".to_owned()));
    }
    let mut seen = HashSet::new();
    if !spec.members.iter().all(|member| seen.insert(member.bot)) {
        return Err(BotsError::Refused(
            "an agent is in the group twice".to_owned(),
        ));
    }
    Ok(GroupSpec {
        name,
        members: spec.members,
    })
}

pub(super) fn refresh_group_sessions(live: &mut Live, bot: BotId) {
    let mut dropped = Vec::new();
    for state in live.groups.values_mut() {
        if let Some(member) = state.members.get_mut(&bot) {
            if member.turn.is_some() {
                member.refresh = true;
            } else if let Some(running) = member.agent.take() {
                dropped.push(running.key);
            }
        }
    }
    for key in dropped {
        forget_key(live, &key);
    }
}

fn drop_member(live: &mut Live, group: GroupId, bot: BotId) -> Option<Arc<Turn>> {
    let member = live.groups.get_mut(&group).and_then(|state| {
        state.pending.remove(&bot);
        state.members.remove(&bot)
    })?;
    if let Some(running) = member.agent {
        forget_key(live, &running.key);
    }
    let turn = member.turn?;
    turn.discard.store(true, Ordering::Relaxed);
    turn.stop.cancel();
    Some(turn)
}

impl<H: Host> Shared<H> {
    pub(super) fn organization(&self) -> Result<BotsResponse, BotsError> {
        let folders = self.store.folders()?;
        let groups = self.store.groups()?;
        let live = self.live();
        Ok(BotsResponse::Organization {
            folders,
            groups: groups
                .into_iter()
                .map(|group| ListedGroup {
                    replying: replying(&live, group.id),
                    group,
                })
                .collect(),
        })
    }

    fn organized<T>(&self, done: Result<T, BotsError>) -> Result<T, BotsError> {
        if done.is_ok() {
            self.publish(BotEvent::OrganizationChanged);
        }
        done
    }

    pub(super) fn create_folder(&self, name: &str) -> Result<BotsResponse, BotsError> {
        let name = display_name(name)?;
        self.organized(self.store.create_folder(&name))
            .map(BotsResponse::Folder)
    }

    pub(super) fn rename_folder(
        &self,
        folder: FolderId,
        name: &str,
    ) -> Result<BotsResponse, BotsError> {
        let name = display_name(name)?;
        self.organized(self.store.rename_folder(folder, &name))
            .map(BotsResponse::Folder)
    }

    pub(super) fn delete_folder(&self, folder: FolderId) -> Result<BotsResponse, BotsError> {
        self.organized(self.store.delete_folder(folder))
            .map(|()| BotsResponse::Accepted)
    }

    pub(super) fn move_bot(
        &self,
        bot: BotId,
        folder: Option<FolderId>,
    ) -> Result<BotsResponse, BotsError> {
        self.organized(self.store.move_bot(bot, folder))
            .map(|()| BotsResponse::Accepted)
    }

    pub(super) fn move_group(
        &self,
        group: GroupId,
        folder: Option<FolderId>,
    ) -> Result<BotsResponse, BotsError> {
        self.organized(self.store.move_group(group, folder))
            .map(|()| BotsResponse::Accepted)
    }

    pub(super) fn create_group(&self, spec: GroupSpec) -> Result<BotsResponse, BotsError> {
        let spec = checked(spec)?;
        self.organized(self.store.create_group(&spec))
            .map(BotsResponse::Group)
    }

    pub(super) fn update_group(
        &self,
        group: GroupId,
        spec: GroupSpec,
    ) -> Result<BotsResponse, BotsError> {
        let spec = checked(spec)?;
        let updated = self.organized(self.store.update_group(group, &spec))?;
        let mut live = self.live();
        let removed: Vec<BotId> = live
            .groups
            .get(&group)
            .map(|state| {
                state
                    .members
                    .keys()
                    .filter(|bot| !spec.members.iter().any(|member| member.bot == **bot))
                    .copied()
                    .collect()
            })
            .unwrap_or_default();
        for bot in removed {
            drop_member(&mut live, group, bot);
            self.publish(BotEvent::GroupTurn {
                group,
                bot,
                replying: false,
            });
        }
        Ok(BotsResponse::Group(updated))
    }

    pub(super) async fn delete_group(&self, group: GroupId) -> Result<BotsResponse, BotsError> {
        self.store.group(group)?;
        self.stop_group(group).await;
        {
            let mut live = self.live();
            let bots: Vec<BotId> = live
                .groups
                .get(&group)
                .map(|state| state.members.keys().copied().collect())
                .unwrap_or_default();
            for bot in bots {
                drop_member(&mut live, group, bot);
            }
            live.groups.remove(&group);
        }
        self.organized(self.store.delete_group(group))
            .map(|()| BotsResponse::Accepted)
    }

    pub(super) async fn forget_bot_in_groups(&self, bot: BotId) {
        let turns: Vec<Arc<Turn>> = {
            let mut live = self.live();
            let groups: Vec<GroupId> = live.groups.keys().copied().collect();
            groups
                .into_iter()
                .filter_map(|group| drop_member(&mut live, group, bot))
                .collect()
        };
        self.publish(BotEvent::OrganizationChanged);
        join_all(turns.iter().map(|turn| turn.ended.cancelled())).await;
    }

    pub(super) fn group_history(&self, group: GroupId) -> Result<BotsResponse, BotsError> {
        self.store.group(group)?;
        let messages = self.store.group_messages(group, 0, HISTORY_LIMIT)?;
        Ok(BotsResponse::GroupHistory {
            messages,
            replying: replying(&self.live(), group),
        })
    }

    pub(super) fn subscribe_group(
        &self,
        group: GroupId,
        bot: BotId,
        events: EventSink<Bots>,
    ) -> Result<BotsResponse, BotsError> {
        self.store.group(group)?;
        let turn = self
            .live()
            .groups
            .get(&group)
            .and_then(|state| state.members.get(&bot))
            .and_then(|member| member.turn.clone());
        let Some(turn) = turn else {
            return Ok(BotsResponse::Idle);
        };
        let (replay, rx) = turn.subscribe();
        tokio::spawn(forward_events(events, replay, rx));
        Ok(BotsResponse::Accepted)
    }

    fn post_group_message(
        &self,
        group: GroupId,
        message: ChatMessage,
    ) -> Result<ChatMessage, BotsError> {
        let id = self.store.add_group_message(group, &message)?;
        let message = ChatMessage { id, ..message };
        self.publish(BotEvent::GroupMessage {
            group,
            message: message.clone(),
        });
        Ok(message)
    }

    fn wake(
        &self,
        group: GroupId,
        state: &mut GroupState,
        bot: BotId,
        by: Option<(BotId, u32)>,
        supervised: bool,
    ) -> Option<(BotId, Arc<Turn>)> {
        let member = state.members.entry(bot).or_default();
        let queued = member.turn.is_some() && member.again;
        let deeper = matches!((member.by, by), (Some((_, kept)), Some((_, next))) if member.turn.is_some() && kept > next);
        if !deeper {
            member.by = by;
        }
        member.floor = 0;
        member.supervised = supervised && (!queued || member.supervised);
        if member.turn.is_some() {
            member.again = true;
            return None;
        }
        let turn = Arc::new(Turn::new());
        member.turn = Some(turn.clone());
        member.idle += 1;
        self.publish(BotEvent::GroupTurn {
            group,
            bot,
            replying: true,
        });
        Some((bot, turn))
    }

    fn hand_off(
        &self,
        group: GroupId,
        state: &mut GroupState,
        spec: &GroupSpec,
        from: (BotId, u32),
        targets: Vec<BotId>,
    ) -> (Vec<(BotId, Arc<Turn>)>, bool) {
        let (bot, depth) = from;
        state.supervise(spec, bot, depth, &targets);
        let (admitted, blocked) = state.admit(spec, bot, depth, targets);
        self.launch(group, state, admitted, blocked)
    }

    fn settle(
        &self,
        group: GroupId,
        state: &mut GroupState,
        spec: &GroupSpec,
    ) -> (Vec<(BotId, Arc<Turn>)>, bool) {
        let (admitted, blocked) = state.settle(spec);
        self.launch(group, state, admitted, blocked)
    }

    fn launch(
        &self,
        group: GroupId,
        state: &mut GroupState,
        admitted: Vec<Wake>,
        blocked: bool,
    ) -> (Vec<(BotId, Arc<Turn>)>, bool) {
        let notice = blocked && !std::mem::replace(&mut state.capped, true);
        let started = admitted
            .into_iter()
            .filter_map(|(target, by, supervised)| {
                self.wake(group, state, target, Some(by), supervised)
            })
            .collect();
        (started, notice)
    }

    fn post_hop_notice(&self, group: GroupId) {
        let _ = self.post_group_message(
            group,
            ChatMessage {
                id: 0,
                role: Role::Notice,
                parts: vec![Part::Text(HOP_NOTICE.to_owned())],
                sent_at_ms: now_ms(),
            },
        );
    }

    pub(super) async fn group_tool(
        self: Arc<Self>,
        bot: BotId,
        name: &str,
        input: &str,
        from: Option<GroupId>,
    ) -> Result<String, String> {
        let place = self.host.place_name().await;
        if name == "groups" {
            return self.groups_of(bot, &place);
        }
        let input: serde_json::Value =
            serde_json::from_str(input).map_err(|error| error.to_string())?;
        let target = input["target"].as_str().unwrap_or_default();
        let text = input["text"].as_str().unwrap_or_default().trim();
        let group = groups::parse_target(target, &place)?;
        let record = self.store.group(group).map_err(|error| describe(&error))?;
        if !record.spec.members.iter().any(|member| member.bot == bot) {
            return Err(format!(
                "you are not a member of group {}",
                record.spec.name
            ));
        }
        if text.is_empty() {
            return Err("write a message first".to_owned());
        }
        validate_message_input(text, &[], &[], &[]).map_err(|error| describe(&error))?;
        let author = self.store.bot(bot).map_err(|error| describe(&error))?;
        self.post_group_message(
            group,
            ChatMessage {
                id: 0,
                role: Role::Member {
                    bot,
                    name: author.spec.name,
                    avatar: Some(author.spec.avatar),
                },
                parts: vec![Part::Text(text.to_owned())],
                sent_at_ms: now_ms(),
            },
        )
        .map_err(|error| describe(&error))?;
        let targets = groups::triggered(&record.spec, Some(bot), text, None, &place);
        let (started, notice) = {
            let mut live = self.live();
            let state = live.groups.entry(group).or_default();
            let depth = if from == Some(group) {
                state.depth(bot)
            } else if state.agent_round() {
                0
            } else {
                state.reached
            };
            let (mut started, notice) =
                self.hand_off(group, state, &record.spec, (bot, depth), targets);
            let (settled, settled_notice) = self.settle(group, state, &record.spec);
            started.extend(settled);
            (started, notice || settled_notice)
        };
        if notice {
            self.post_hop_notice(group);
        }
        self.spawn_group_turns(group, started);
        Ok(format!("posted to group {}", record.spec.name))
    }

    fn groups_of(&self, bot: BotId, place: &str) -> Result<String, String> {
        let folders = self.store.folders().map_err(|error| describe(&error))?;
        let mut listed = Vec::new();
        for group in self.store.groups().map_err(|error| describe(&error))? {
            if !group.spec.members.iter().any(|member| member.bot == bot) {
                continue;
            }
            let members: Vec<serde_json::Value> = group
                .spec
                .members
                .iter()
                .filter_map(|member| self.store.bot(member.bot).ok())
                .map(|member| serde_json::json!({ "id": member.id.0, "name": member.spec.name }))
                .collect();
            let folder = group
                .folder
                .and_then(|id| folders.iter().find(|folder| folder.id == id));
            listed.push(serde_json::json!({
                "id": group.id.0,
                "target": format!("{place}:{}", group.id.0),
                "name": group.spec.name,
                "folder_id": folder.map(|folder| folder.id.0),
                "folder_name": folder.map(|folder| folder.name.clone()),
                "members": members,
            }));
        }
        Ok(serde_json::Value::Array(listed).to_string())
    }

    fn spawn_group_turns(self: &Arc<Self>, group: GroupId, started: Vec<(BotId, Arc<Turn>)>) {
        for (bot, turn) in started {
            tokio::spawn(self.clone().run_group_turn(group, bot, turn));
        }
    }

    pub(super) async fn send_group(
        self: Arc<Self>,
        group: GroupId,
        text: String,
        reply_to: Option<u64>,
    ) -> Result<BotsResponse, BotsError> {
        let record = self.store.group(group)?;
        let text = text.trim().to_owned();
        if text.is_empty() {
            return Err(BotsError::Refused("write a message first".to_owned()));
        }
        validate_message_input(&text, &[], &[], &[])?;
        let quote = reply_to
            .map(|id| self.store.group_message(group, id))
            .transpose()?
            .flatten()
            .and_then(|message| context::quote(&message, None));
        let replied = match &quote {
            Some(Part::Reply { bot, .. }) => *bot,
            _ => None,
        };
        let parts = quote
            .into_iter()
            .chain([Part::Text(text.clone())])
            .collect();
        self.post_group_message(
            group,
            ChatMessage {
                id: 0,
                role: Role::User,
                parts,
                sent_at_ms: now_ms(),
            },
        )?;
        let place = self.host.place_name().await;
        let targets = groups::triggered(&record.spec, None, &text, replied, &place);
        let started = {
            let mut live = self.live();
            let state = live.groups.entry(group).or_default();
            state.owner_round();
            targets
                .into_iter()
                .filter_map(|bot| self.wake(group, state, bot, None, false))
                .collect()
        };
        self.spawn_group_turns(group, started);
        Ok(BotsResponse::Accepted)
    }

    pub(super) fn deliver_worker_entry(
        self: Arc<Self>,
        bot: Bot,
        session: SessionId,
        entry: ChatMessage,
    ) -> Result<BotsResponse, BotsError> {
        let group = self
            .store
            .worker_group(session)?
            .filter(|(_, owner)| *owner == bot.id)
            .and_then(|(group, _)| self.store.group(group).ok())
            .filter(|group| group.spec.members.iter().any(|member| member.bot == bot.id));
        let Some(group) = group else {
            return self.deliver_incoming(bot, entry);
        };
        let started = {
            let mut live = self.live();
            let state = live.groups.entry(group.id).or_default();
            let floor = if state.agent_round() {
                0
            } else {
                state.reached
            };
            state.members.entry(bot.id).or_default().reports.push(entry);
            let started = self.wake(group.id, state, bot.id, None, false);
            state.members.entry(bot.id).or_default().floor = floor;
            started
        };
        self.spawn_group_turns(group.id, started.into_iter().collect());
        Ok(BotsResponse::Accepted)
    }

    pub(super) async fn stop_group(&self, group: GroupId) {
        let turns: Vec<Arc<Turn>> = {
            let mut live = self.live();
            let Some(state) = live.groups.get_mut(&group) else {
                return;
            };
            state.pause();
            state
                .members
                .values_mut()
                .filter_map(|member| {
                    member.again = false;
                    member.turn.clone()
                })
                .collect()
        };
        for turn in &turns {
            turn.stop.cancel();
        }
        join_all(turns.iter().map(|turn| {
            tokio::time::timeout(
                STOP_GRACE + std::time::Duration::from_secs(2),
                turn.ended.cancelled(),
            )
        }))
        .await;
    }

    pub(super) async fn clear_group(&self, group: GroupId) -> Result<BotsResponse, BotsError> {
        self.store.group(group)?;
        self.stop_group(group).await;
        {
            let mut live = self.live();
            let live = &mut *live;
            let state = live.groups.entry(group).or_default();
            state.epoch += 1;
            state.owner_round();
            let mut dropped = Vec::new();
            for member in state.members.values_mut() {
                member.seen = 0;
                member.again = false;
                member.reports.clear();
                if let Some(running) = member.agent.take() {
                    dropped.push(running.key);
                }
            }
            for key in dropped {
                forget_key(live, &key);
            }
        }
        self.store.clear_group_messages(group)?;
        self.publish(BotEvent::GroupCleared(group));
        Ok(BotsResponse::Accepted)
    }

    async fn run_group_turn(self: Arc<Self>, group: GroupId, bot: BotId, mut turn: Arc<Turn>) {
        loop {
            let (epoch, depth) = self
                .live()
                .groups
                .get(&group)
                .map_or((0, 0), |state| (state.epoch, state.depth(bot)));
            let timeout = self.config.turn_idle_timeout;
            let watchdog = (!timeout.is_zero()).then(|| {
                let turn = turn.clone();
                tokio::spawn(async move { turn.watch_inactivity(timeout).await })
            });
            let mut outcome = self.group_reply(group, bot, epoch, &turn).await;
            if let Some(watchdog) = watchdog {
                watchdog.abort();
            }
            if turn.timed_out.load(Ordering::Relaxed) {
                outcome = Err(format!(
                    "stopped after {} of inactivity",
                    super::describe_span(timeout)
                ));
            }
            self.finalize_generations(bot, &turn).await;
            let mut parts = turn.snapshot_parts();
            if let Err(error) = &outcome {
                parts.push(Part::Text(format!("\n\n[{error}]")));
            }
            let silent = outcome.is_ok() && groups::is_no_reply(&parts);
            let stopped = turn.stop.is_cancelled() || turn.discard.load(Ordering::Relaxed);
            let current = self
                .live()
                .groups
                .get(&group)
                .is_some_and(|state| state.epoch == epoch);
            let posted = match self.store.bot(bot) {
                Ok(record)
                    if !silent
                        && !parts.is_empty()
                        && current
                        && !turn.discard.load(Ordering::Relaxed) =>
                {
                    self.post_group_message(
                        group,
                        ChatMessage {
                            id: 0,
                            role: Role::Member {
                                bot,
                                name: record.spec.name,
                                avatar: Some(record.spec.avatar),
                            },
                            parts,
                            sent_at_ms: now_ms(),
                        },
                    )
                    .inspect_err(|error| {
                        eprintln!(
                            "bots cannot store a group reply of bot {}: {error:?}",
                            bot.0
                        );
                    })
                    .ok()
                }
                _ => None,
            };
            let counted = posted.is_some();
            let record = self.store.group(group).ok();
            let targets = match (&outcome, posted, &record) {
                (Ok(()), Some(message), Some(record)) if !stopped => {
                    let place = self.host.place_name().await;
                    Some(groups::triggered(
                        &record.spec,
                        Some(bot),
                        &groups::reply_text(&message.parts),
                        None,
                        &place,
                    ))
                }
                _ => None,
            };
            let (next, started, notice, idle, rescued) = {
                let mut live = self.live();
                let Some(state) = live.groups.get_mut(&group) else {
                    turn.finish(BotEvent::Finished);
                    turn.ended.cancel();
                    return;
                };
                if counted {
                    *state.turns.entry(bot).or_default() += 1;
                }
                let mut rescued = Vec::new();
                if let Some(member) = state.members.get_mut(&bot) {
                    let inflight = std::mem::take(&mut member.inflight);
                    if !counted {
                        rescued.extend(inflight);
                    }
                    if outcome.is_err() && (!member.again || stopped) {
                        rescued.append(&mut member.reports);
                    }
                }
                let (mut started, notice) = match (&record, targets) {
                    (Some(record), Some(targets)) => {
                        self.hand_off(group, state, &record.spec, (bot, depth), targets)
                    }
                    _ => (Vec::new(), false),
                };
                let mut owner = state.members.get_mut(&bot).filter(|member| {
                    member
                        .turn
                        .as_ref()
                        .is_some_and(|current| Arc::ptr_eq(current, &turn))
                });
                let again = owner
                    .as_mut()
                    .is_some_and(|member| std::mem::take(&mut member.again))
                    && !stopped;
                let (next, idle) = match owner {
                    Some(member) if again => {
                        let chained = Arc::new(Turn::new());
                        member.turn = Some(chained.clone());
                        (Some(chained), None)
                    }
                    Some(member) => {
                        member.turn = None;
                        self.publish(BotEvent::GroupTurn {
                            group,
                            bot,
                            replying: false,
                        });
                        (None, Some(member.idle))
                    }
                    None => (None, None),
                };
                let (settled, settled_notice) = match &record {
                    Some(record) => self.settle(group, state, &record.spec),
                    None => (Vec::new(), false),
                };
                started.extend(settled);
                (next, started, notice || settled_notice, idle, rescued)
            };
            if !rescued.is_empty()
                && let Ok(record) = self.store.bot(bot)
            {
                for entry in rescued {
                    if let Err(error) = self.clone().deliver_incoming(record.clone(), entry) {
                        eprintln!(
                            "bots cannot hand a worker report of bot {} back to its chat: {error:?}",
                            bot.0
                        );
                    }
                }
            }
            if notice {
                self.post_hop_notice(group);
            }
            self.spawn_group_turns(group, started);
            turn.finish(match outcome {
                Ok(()) => BotEvent::Finished,
                Err(error) => BotEvent::Failed(error),
            });
            turn.ended.cancel();
            if let Some(chained) = next {
                turn = chained;
                continue;
            }
            if let Some(idle) = idle {
                tokio::spawn(self.drop_idle_group_agent(group, bot, idle));
            }
            break;
        }
    }

    async fn drop_idle_group_agent(self: Arc<Self>, group: GroupId, bot: BotId, idle: u64) {
        tokio::time::sleep(IDLE_STOP).await;
        let mut live = self.live();
        let running = live
            .groups
            .get_mut(&group)
            .and_then(|state| state.members.get_mut(&bot))
            .filter(|member| member.idle == idle && member.turn.is_none())
            .and_then(|member| member.agent.take());
        if let Some(running) = running {
            forget_key(&mut live, &running.key);
        }
    }

    async fn group_reply(
        &self,
        group: GroupId,
        bot: BotId,
        epoch: u64,
        turn: &Turn,
    ) -> Result<(), String> {
        let record = self.store.bot(bot).map_err(|error| describe(&error))?;
        let spec = self.store.group(group).map_err(|error| describe(&error))?;
        if !spec.spec.members.iter().any(|member| member.bot == bot) {
            return Ok(());
        }
        let (record, spec) = (&record, &spec);
        self.retrying(turn, move || {
            self.group_reply_once(record, spec, epoch, turn)
        })
        .await
    }

    fn keep_group_agent(
        &self,
        group: GroupId,
        bot: BotId,
        epoch: u64,
        running: Running,
        turn: &Turn,
    ) {
        let mut live = self.live();
        let live = &mut *live;
        let alive = !turn.discard.load(Ordering::Relaxed)
            && !running.agent.is_stopped()
            && live.keys.contains_key(&running.key);
        match live
            .groups
            .get_mut(&group)
            .filter(|state| alive && state.epoch == epoch)
            .and_then(|state| state.members.get_mut(&bot))
        {
            Some(member) => member.agent = Some(running),
            None => forget_key(live, &running.key),
        }
    }

    async fn group_reply_once(
        &self,
        bot: &Bot,
        group: &Group,
        epoch: u64,
        turn: &Turn,
    ) -> Result<(), ReplyError> {
        let (idle, seen, round, reports) = {
            let mut live = self.live();
            let live = &mut *live;
            let Some(state) = live.groups.get_mut(&group.id) else {
                return Ok(());
            };
            let used = state.turns.get(&bot.id).copied().unwrap_or(0);
            let exhausted = state.paused
                || state.depth(bot.id) >= MAX_AGENT_DEPTH
                || used + 1 >= groups::turn_cap(&group.spec, bot.id);
            let Some(member) = state.members.get_mut(&bot.id) else {
                return Ok(());
            };
            let round = groups::Round {
                by: member.by,
                last: member.by.is_some() && exhausted,
                worker: !member.reports.is_empty(),
                supervised: member.supervised,
            };
            let reports = member.reports.clone();
            let stale = std::mem::take(&mut member.refresh);
            let seen = member.seen;
            match member.agent.take() {
                Some(running) if stale || running.agent.is_stopped() => {
                    forget_key(live, &running.key);
                    (None, seen, round, reports)
                }
                idle => (idle, seen, round, reports),
            }
        };
        let mut running = match idle {
            Some(running) => running,
            None => tokio::select! {
                started = self.start(bot) => started?,
                () = turn.stop.cancelled() => return Ok(()),
            },
        };
        self.live()
            .group_keys
            .insert(running.key.clone(), (group.id, bot.id));
        if turn.stop.is_cancelled() {
            self.keep_group_agent(group.id, bot.id, epoch, running, turn);
            return Ok(());
        }
        let fatal = |live: &Self, running: &Running, error: String| {
            forget_key(&mut live.live(), &running.key);
            ReplyError::Fatal(error)
        };
        let spec = match self.store.bot(bot.id) {
            Ok(stored) => stored.spec,
            Err(error) => return Err(fatal(self, &running, describe(&error))),
        };
        let choosing = tokio::select! {
            guard = self.choice_lock(bot.id).lock_owned() => guard,
            () = turn.stop.cancelled() => {
                self.keep_group_agent(group.id, bot.id, epoch, running, turn);
                return Ok(());
            }
        };
        if let Err(error) = self.sync_choices(&mut running, &spec).await {
            eprintln!(
                "bots cannot apply the model or effort of bot {} in a group: {error}",
                bot.id.0
            );
        }
        drop(choosing);
        let fresh = !running.primed;
        let messages = if fresh {
            self.store.group_messages(group.id, 0, groups::HISTORY)
        } else {
            self.store
                .group_messages(group.id, seen, NEW_MESSAGES_LIMIT)
                .map(|messages| {
                    messages
                        .into_iter()
                        .filter(|message| {
                            !matches!(message.role, Role::Member { bot: author, .. } if author == bot.id)
                        })
                        .collect()
                })
        };
        let messages = match messages {
            Ok(messages) => messages,
            Err(error) => return Err(fatal(self, &running, describe(&error))),
        };
        if !fresh && messages.is_empty() && reports.is_empty() {
            self.keep_group_agent(group.id, bot.id, epoch, running, turn);
            return Ok(());
        }
        let members: Vec<Bot> = group
            .spec
            .members
            .iter()
            .filter_map(|member| self.store.bot(member.bot).ok())
            .collect();
        let place = self.host.place_name().await;
        let body = groups::with_worker_reports(
            groups::prompt(
                &group.spec,
                &members,
                &place,
                bot.id,
                &messages,
                fresh,
                round,
            ),
            &reports,
        );
        let body = match self.with_organization(&mut running, &place, body) {
            Ok(body) => context::with_turn_reminder(&body, spec.orchestrate),
            Err(error) => return Err(fatal(self, &running, describe(&error))),
        };
        let prompt_text = if fresh {
            let (memory, settings) = match (self.store.memory(bot.id), self.store.settings()) {
                (Ok(memory), Ok(settings)) => (memory, settings),
                (Err(error), _) | (_, Err(error)) => {
                    return Err(fatal(self, &running, describe(&error)));
                }
            };
            let system = (!running.system_delivered).then(|| {
                context::system_prompt(bot, &self.workspace(bot.id), settings.generative_ui)
            });
            context::first_prompt(system.as_deref(), false, &memory, &[], &body)
        } else {
            body
        };
        let blocks =
            match self.prompt_blocks(bot.id, running.caps, prompt_text, &Attached::default()) {
                Ok(blocks) => blocks,
                Err(error) => return Err(fatal(self, &running, error)),
            };
        running.primed = true;
        if let Some(last) = messages.iter().map(|message| message.id).max()
            && let Some(member) = self
                .live()
                .groups
                .get_mut(&group.id)
                .and_then(|state| state.members.get_mut(&bot.id))
        {
            member.seen = member.seen.max(last);
        }
        match self.prompt(&mut running, blocks, turn).await {
            Ok(()) => {
                if let Some(member) = self
                    .live()
                    .groups
                    .get_mut(&group.id)
                    .and_then(|state| state.members.get_mut(&bot.id))
                {
                    let delivered = reports.len().min(member.reports.len());
                    let consumed: Vec<ChatMessage> = member.reports.drain(..delivered).collect();
                    member.inflight.extend(consumed);
                }
                self.keep_group_agent(group.id, bot.id, epoch, running, turn);
                Ok(())
            }
            Err(error) => {
                forget_key(&mut self.live(), &running.key);
                Err(self.classify_agent_failure(&bot.spec.provider, error))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::GroupMember;

    use super::*;

    fn spec(members: &[(u64, bool)]) -> GroupSpec {
        GroupSpec {
            name: "Trading".to_owned(),
            members: members
                .iter()
                .map(|(bot, supervise_agents)| GroupMember {
                    bot: BotId(*bot),
                    reply_without_mention: false,
                    supervise_agents: *supervise_agents,
                })
                .collect(),
        }
    }

    fn running(state: &mut GroupState, bots: &[u64]) {
        for bot in bots {
            state.members.entry(BotId(*bot)).or_default().turn = Some(Arc::new(Turn::new()));
        }
    }

    fn finish(state: &mut GroupState, bot: u64) {
        state.members.entry(BotId(bot)).or_default().turn = None;
        *state.turns.entry(BotId(bot)).or_default() += 1;
    }

    #[test]
    fn agents_can_restart_the_round_only_a_couple_of_times_between_owner_messages() {
        let mut state = GroupState::default();
        for _ in 0..MAX_AGENT_ROUNDS_BETWEEN_OWNER_MSGS {
            state.reached = MAX_AGENT_DEPTH;
            state.capped = true;
            assert!(state.agent_round());
            assert_eq!((state.reached, state.capped), (0, false));
        }
        state.reached = MAX_AGENT_DEPTH;
        state.capped = true;
        assert!(!state.agent_round());
        assert_eq!((state.reached, state.capped), (MAX_AGENT_DEPTH, true));

        state.owner_round();
        state.reached = MAX_AGENT_DEPTH;
        assert!(state.agent_round());
        assert_eq!(state.reached, 0);
    }

    #[test]
    fn agent_round_budget_refills_after_the_group_has_been_quiet() {
        let mut state = GroupState {
            agent_rounds: MAX_AGENT_ROUNDS_BETWEEN_OWNER_MSGS,
            agent_round_at: Instant::now().checked_sub(AGENT_ROUND_REFILL),
            reached: MAX_AGENT_DEPTH,
            ..GroupState::default()
        };
        assert!(state.agent_round());
        assert_eq!(state.reached, 0);
    }

    #[test]
    fn a_parallel_fan_out_costs_one_depth_level_and_the_chain_stops_past_the_cap() {
        let group = spec(&[(1, true), (2, false), (3, false), (4, false), (5, false)]);
        let mut state = GroupState::default();
        let (admitted, blocked) =
            state.admit(&group, BotId(1), 0, vec![BotId(2), BotId(3), BotId(4)]);
        assert!(!blocked);
        assert_eq!(
            admitted,
            [2, 3, 4].map(|bot| (BotId(bot), (BotId(1), 1), false))
        );
        assert_eq!(state.reached, 1);
        let (admitted, blocked) = state.admit(&group, BotId(1), 2, vec![BotId(5)]);
        assert_eq!(admitted, [(BotId(5), (BotId(1), 3), false)]);
        assert!(!blocked);
        let (admitted, blocked) = state.admit(&group, BotId(5), MAX_AGENT_DEPTH, vec![BotId(2)]);
        assert!(admitted.is_empty());
        assert!(blocked);
    }

    #[test]
    fn a_supervisor_waits_for_every_running_sibling_and_wakes_once_at_the_deepest_level() {
        let group = spec(&[(1, true), (2, false), (3, false), (4, false)]);
        let mut state = GroupState::default();
        running(&mut state, &[2, 3, 4]);
        state.members.entry(BotId(2)).or_default().by = Some((BotId(1), 1));

        finish(&mut state, 2);
        state.supervise(&group, BotId(2), 1, &[]);
        assert_eq!(state.settle(&group), (Vec::new(), false));
        finish(&mut state, 3);
        assert_eq!(state.settle(&group), (Vec::new(), false));
        finish(&mut state, 4);
        state.supervise(&group, BotId(4), 1, &[]);
        assert_eq!(
            state.settle(&group),
            (vec![(BotId(1), (BotId(4), 2), true)], false)
        );
        assert!(state.pending.is_empty());
        assert_eq!(state.settle(&group), (Vec::new(), false));
    }

    #[test]
    fn a_supervisor_is_not_woken_for_its_own_message_twice_when_tagged_or_after_a_stop() {
        let group = spec(&[(1, true), (2, false)]);
        let mut state = GroupState::default();
        state.supervise(&group, BotId(1), 0, &[]);
        state.supervise(&group, BotId(2), 0, &[BotId(1)]);
        assert!(state.pending.is_empty());

        state.supervise(&group, BotId(2), 1, &[]);
        state.pause();
        assert!(state.pending.is_empty());
        state.supervise(&group, BotId(2), 1, &[]);
        assert_eq!(state.settle(&group), (Vec::new(), true));
    }

    #[test]
    fn a_member_woken_without_a_handoff_starts_from_its_floor() {
        let mut state = GroupState::default();
        state.members.entry(BotId(1)).or_default().floor = 3;
        assert_eq!(state.depth(BotId(1)), 3);
        state.members.entry(BotId(1)).or_default().by = Some((BotId(2), 1));
        assert_eq!(state.depth(BotId(1)), 1);
        assert_eq!(state.depth(BotId(9)), 0);
    }

    #[test]
    fn a_supervisor_gets_one_more_turn_per_round_than_other_members() {
        let group = spec(&[(1, true), (2, false)]);
        let mut state = GroupState::default();
        for _ in 0..groups::MAX_SUPERVISOR_TURNS_PER_USER_MSG {
            assert!(state.turns_left(&group, BotId(1)));
            finish(&mut state, 1);
        }
        assert!(!state.turns_left(&group, BotId(1)));
        for _ in 0..groups::MAX_AGENT_TURNS_PER_USER_MSG {
            finish(&mut state, 2);
        }
        assert!(!state.turns_left(&group, BotId(2)));
    }
}
