import { messageText, previewLine } from "@/bots/chat-model"
import type { BotChatState } from "@/bots/chat-store"
import { formatMessageTime } from "@/bots/chat-time"
import type { Avatar, ListedBot, ListedGroup, MessageDto, Organization } from "@/bots/ipc"
import { botKey, groupKey, isUnseen, type PlaceBots } from "@/bots/store"
import type { VoiceCall, VoicePhase } from "@/bots/voice-store"
import type { PlaceId, PlaceSnapshot, Session } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"

export const CAR_SNAPSHOT_VERSION = 1

export type AgentSection = "needsYou" | "pinned" | "recent"

export type AgentStatus = "needsYou" | "working" | "newReply" | "idle"

export type CarAgent = {
  place: PlaceId
  bot: number
  name: string
  avatar: { shape: string; color: string }
  section: AgentSection
  status: AgentStatus
  subtitle: string
  reply: string | null
}

export type CarChannel = { place: PlaceId; group: number; name: string; members: number; subtitle: string }

export type CarSnapshot = {
  version: number
  updatedAtMs: number
  agents: CarAgent[]
  channels: CarChannel[]
  voice: { place: PlaceId; bot: number; phase: VoicePhase } | null
}

export type CarInput = {
  places: readonly PlaceSnapshot[]
  bots: ReadonlyMap<PlaceId, PlaceBots>
  organization: ReadonlyMap<PlaceId, Organization>
  pinned: readonly string[]
  activity: Readonly<Record<string, number>>
  seen: Readonly<Record<string, number>>
  chats: ReadonlyMap<string, BotChatState>
  voice: VoiceCall | null
}

type Ranked = { agent: CarAgent; activityMs: number; pin: number }

type RankedChannel = { channel: CarChannel; activityMs: number }

const SECTION_RANK: Record<AgentSection, number> = { needsYou: 0, pinned: 1, recent: 2 }

function withDetail(label: string, detail: string | null | undefined): string {
  const trimmed = detail?.trim() ?? ""
  return trimmed === "" ? label : `${label} · ${trimmed}`
}

function openQuestion(messages: readonly MessageDto[]): boolean {
  const last = messages.findLast((message) => message.role !== "system")
  return last?.role === "assistant" && last.parts.some((part) => part.type === "ui" && part.component.kind === "questionnaire")
}

function latestReply(messages: readonly MessageDto[]): string | null {
  const reply = messages.findLast((message) => message.role === "assistant" && messageText(message) !== "")
  return reply === undefined ? null : previewLine(messageText(reply))
}

function carAvatar(avatar: Avatar): CarAgent["avatar"] {
  return { shape: avatar.shape, color: avatar.color }
}

function agentState(
  listed: ListedBot,
  workers: readonly Session[],
  messages: readonly MessageDto[],
  unseen: boolean,
  activityMs: number,
  time: (ms: number) => string,
): Pick<CarAgent, "status" | "subtitle"> {
  const waiting = workers.find((worker) => worker.state === "waiting")
  if (waiting !== undefined) return { status: "needsYou", subtitle: withDetail("Needs you", waiting.statusText ?? waiting.name) }
  if (openQuestion(messages)) return { status: "needsYou", subtitle: "Needs you · Question" }
  const working = workers.find((worker) => worker.state === "working")
  if (listed.replying || working !== undefined) return { status: "working", subtitle: withDetail("Working", working?.statusText) }
  if (unseen) return { status: "newReply", subtitle: withDetail("New reply", time(activityMs)) }
  return { status: "idle", subtitle: "Idle" }
}

function rankedAgents(snapshot: PlaceSnapshot, input: CarInput, time: (ms: number) => string): Ranked[] {
  return (input.bots.get(snapshot.place)?.bots ?? []).map((listed) => {
    const key = botKey(snapshot.place, listed.bot.id)
    const activityMs = input.activity[key] ?? 0
    const messages = input.chats.get(key)?.messages ?? []
    const workers = snapshot.sessions.filter((session) => session.ownerBot === listed.bot.id)
    const state = agentState(listed, workers, messages, isUnseen(key, false, input.activity, input.seen), activityMs, time)
    const pin = input.pinned.indexOf(key)
    const section: AgentSection = state.status === "needsYou" ? "needsYou" : pin >= 0 ? "pinned" : "recent"
    return {
      agent: { place: snapshot.place, bot: listed.bot.id, name: listed.bot.spec.name, avatar: carAvatar(listed.bot.spec.avatar), section, ...state, reply: latestReply(messages) },
      activityMs,
      pin,
    }
  })
}

function byPriority(a: Ranked, b: Ranked): number {
  const section = SECTION_RANK[a.agent.section] - SECTION_RANK[b.agent.section]
  if (section !== 0) return section
  if (a.agent.section === "pinned") return a.pin - b.pin
  return b.activityMs - a.activityMs || a.agent.name.localeCompare(b.agent.name)
}

function carChannel(snapshot: PlaceSnapshot, listed: ListedGroup, input: CarInput, time: (ms: number) => string): RankedChannel {
  const { place } = snapshot
  const key = groupKey(place, listed.group.id)
  const activityMs = input.activity[key] ?? 0
  const names = new Map((input.bots.get(place)?.bots ?? []).map((bot) => [bot.bot.id, bot.bot.spec.name]))
  const members = listed.group.spec.members.length
  const replying = listed.replying.flatMap((bot) => names.get(bot) ?? [])
  const subtitle =
    listed.replying.length > 0
      ? withDetail("Working", replying.join(", "))
      : isUnseen(key, false, input.activity, input.seen)
        ? withDetail("New message", time(activityMs))
        : `${String(members)} ${members === 1 ? "agent" : "agents"}`
  return { channel: { place, group: listed.group.id, name: listed.group.spec.name, members, subtitle }, activityMs }
}

export function carSnapshot(input: CarInput, updatedAtMs: number, time: (ms: number) => string = formatMessageTime): CarSnapshot {
  const connected = input.places.filter(isConnected)
  const agents = connected
    .flatMap((snapshot) => rankedAgents(snapshot, input, time))
    .sort(byPriority)
    .map(({ agent }) => agent)
  const channels = connected
    .flatMap((snapshot) => (input.organization.get(snapshot.place)?.groups ?? []).map((listed) => carChannel(snapshot, listed, input, time)))
    .sort((a, b) => b.activityMs - a.activityMs || a.channel.name.localeCompare(b.channel.name))
    .map(({ channel }) => channel)
  const voice = input.voice === null ? null : { place: input.voice.place, bot: input.voice.bot, phase: input.voice.phase }
  return { version: CAR_SNAPSHOT_VERSION, updatedAtMs, agents, channels, voice }
}
