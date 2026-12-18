import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { appendMessage, applyChunk } from "./chat-model"
import {
  botGroupHistory,
  clearBotGroup,
  sendToBotGroup,
  stopBotGroup,
  subscribeBotGroup,
  type ChunkDto,
  type MessageDto,
  type PartDto,
} from "./ipc"
import { groupKey, markGroupReplying, recordGroupActivity } from "./store"

export type GroupChatState = {
  messages: readonly MessageDto[]
  live: ReadonlyMap<number, readonly PartDto[]>
  replying: readonly number[]
  loading: boolean
  sending: boolean
  error: string | null
}

export const EMPTY_GROUP_CHAT: GroupChatState = { messages: [], live: new Map(), replying: [], loading: true, sending: false, error: null }

export const groupChatsStore = createStore<ReadonlyMap<string, GroupChatState>>(new Map())

const attached = new Set<string>()

function chatOf(key: string): GroupChatState {
  return groupChatsStore.get().get(key) ?? EMPTY_GROUP_CHAT
}

function patch(key: string, change: (previous: GroupChatState) => GroupChatState): void {
  groupChatsStore.set(new Map(groupChatsStore.get()).set(key, change(chatOf(key))))
}

function withLive(live: ReadonlyMap<number, readonly PartDto[]>, bot: number, parts: readonly PartDto[] | null): ReadonlyMap<number, readonly PartDto[]> {
  const next = new Map(live)
  if (parts === null) next.delete(bot)
  else next.set(bot, parts)
  return next
}

function memberKey(place: PlaceId, group: number, bot: number): string {
  return `${groupKey(place, group)}:${String(bot)}`
}

export function isGroupBusy(chat: GroupChatState): boolean {
  return chat.replying.length > 0
}

function attachMember(place: PlaceId, group: number, bot: number): void {
  const key = groupKey(place, group)
  const member = memberKey(place, group, bot)
  if (attached.has(member)) return
  attached.add(member)
  const onChunk = (chunk: ChunkDto) => {
    if (chunk.type === "finished" || chunk.type === "failed" || chunk.type === "disconnected") {
      attached.delete(member)
      patch(key, (previous) => ({ ...previous, live: withLive(previous.live, bot, null) }))
      if (chunk.type === "disconnected") void loadGroupChat(place, group)
      else if (chatOf(key).replying.includes(bot)) attachMember(place, group, bot)
      return
    }
    patch(key, (previous) => ({ ...previous, live: withLive(previous.live, bot, applyChunk(previous.live.get(bot) ?? [], chunk)) }))
  }
  subscribeBotGroup(place, group, bot, onChunk)
    .then((running) => {
      if (!running) attached.delete(member)
    })
    .catch((failure: unknown) => {
      attached.delete(member)
      patch(key, (previous) => ({ ...previous, error: `Could not follow the reply: ${String(failure)}` }))
    })
}

export async function loadGroupChat(place: PlaceId, group: number): Promise<void> {
  const key = groupKey(place, group)
  patch(key, (previous) => ({ ...previous, loading: previous.messages.length === 0 }))
  try {
    const history = await botGroupHistory(place, group)
    patch(key, (previous) => ({ ...previous, messages: history.messages, replying: history.replying, loading: false, error: null }))
    for (const bot of history.replying) attachMember(place, group, bot)
  } catch (failure) {
    patch(key, (previous) => ({ ...previous, loading: false, error: `Could not load the conversation: ${String(failure)}` }))
  }
}

export async function sendGroupChat(place: PlaceId, group: number, text: string, replyTo?: number): Promise<void> {
  const key = groupKey(place, group)
  patch(key, (previous) => ({ ...previous, sending: true, error: null }))
  try {
    await sendToBotGroup(place, group, text, replyTo)
    patch(key, (previous) => ({ ...previous, sending: false }))
  } catch (failure) {
    patch(key, (previous) => ({ ...previous, sending: false, error: `Could not send: ${String(failure)}` }))
    throw failure
  }
}

export async function stopGroupChat(place: PlaceId, group: number): Promise<void> {
  try {
    await stopBotGroup(place, group)
  } catch (failure) {
    showGroupChatError(place, group, `Could not stop: ${String(failure)}`)
  }
}

export async function clearGroupChat(place: PlaceId, group: number): Promise<void> {
  await clearBotGroup(place, group)
}

export function showGroupChatError(place: PlaceId, group: number, error: string | null): void {
  patch(groupKey(place, group), (previous) => ({ ...previous, error }))
}

export function forgetGroupChat(place: PlaceId, group: number): void {
  const key = groupKey(place, group)
  if (!groupChatsStore.get().has(key)) return
  const next = new Map(groupChatsStore.get())
  next.delete(key)
  groupChatsStore.set(next)
}

export function receiveGroupMessage(place: PlaceId, group: number, message: MessageDto): void {
  const key = groupKey(place, group)
  if (message.member !== undefined) recordGroupActivity(place, group, message.sentAtMs)
  if (!groupChatsStore.get().has(key)) return
  const author = message.member?.botId
  patch(key, (previous) => ({
    ...previous,
    messages: appendMessage(previous.messages, message),
    live: author === undefined ? previous.live : withLive(previous.live, author, null),
  }))
}

export function receiveGroupTurn(place: PlaceId, group: number, bot: number, replying: boolean): void {
  markGroupReplying(place, group, bot, replying)
  const key = groupKey(place, group)
  if (!groupChatsStore.get().has(key)) return
  patch(key, (previous) => ({
    ...previous,
    replying: replying ? [...new Set([...previous.replying, bot])] : previous.replying.filter((id) => id !== bot),
    live: replying ? withLive(previous.live, bot, previous.live.get(bot) ?? []) : withLive(previous.live, bot, null),
  }))
  if (replying) attachMember(place, group, bot)
}

export function receiveGroupCleared(place: PlaceId, group: number): void {
  const key = groupKey(place, group)
  if (!groupChatsStore.get().has(key)) return
  patch(key, (previous) => ({ ...previous, messages: [], live: new Map() }))
}
