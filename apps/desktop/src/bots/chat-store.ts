import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { appendMessage, applyChunk, INTERNAL_KINDS, isLastChunk, withNewerEvents } from "./chat-model"
import {
  botHistory,
  sendToBot,
  subscribeBot,
  type BotReport,
  type ChunkDto,
  type MessageDto,
  type Outgoing,
  type PartDto,
} from "./ipc"
import { botKey, botsStore, markBotReplying, recordBotActivity, refreshBots } from "./store"

export type ChatStatus = "loading" | "idle" | "sending" | "streaming"

export type BotChatState = {
  messages: readonly MessageDto[]
  live: readonly PartDto[] | null
  status: ChatStatus
  error: string | null
}

export const EMPTY_CHAT: BotChatState = { messages: [], live: null, status: "loading", error: null }

export const chatsStore = createStore<ReadonlyMap<string, BotChatState>>(new Map())

const generations = new Map<string, number>()
const silentTurns = new Set<string>()

function chatOf(key: string): BotChatState {
  return chatsStore.get().get(key) ?? EMPTY_CHAT
}

function patch(key: string, change: (previous: BotChatState) => BotChatState): void {
  chatsStore.set(new Map(chatsStore.get()).set(key, change(chatOf(key))))
}

function nextGeneration(key: string): number {
  const next = (generations.get(key) ?? 0) + 1
  generations.set(key, next)
  return next
}

function current(key: string, generation: number): boolean {
  return generations.get(key) === generation
}

export function isChatBusy(chat: BotChatState): boolean {
  return chat.status === "sending" || chat.status === "streaming"
}

async function settle(place: PlaceId, bot: number, generation: number, error: string | null): Promise<void> {
  const key = botKey(place, bot)
  recordBotActivity(place, bot, Date.now())
  void refreshBots(place)
  try {
    const history = await botHistory(place, bot)
    if (!current(key, generation)) return
    patch(key, (previous) => ({ messages: withNewerEvents(history.messages, previous.messages), live: null, status: "idle", error }))
    if (history.replying !== null) void attachChat(place, bot)
  } catch (failure) {
    if (!current(key, generation)) return
    patch(key, (previous) => ({ ...previous, live: null, status: "idle", error: error ?? String(failure) }))
  }
}

function chunkHandler(place: PlaceId, bot: number, generation: number): (chunk: ChunkDto) => void {
  const key = botKey(place, bot)
  return (chunk) => {
    if (!current(key, generation)) return
    patch(key, (previous) => ({
      ...previous,
      status: isLastChunk(chunk) ? previous.status : "streaming",
      live: applyChunk(previous.live ?? [], chunk),
    }))
    if (chunk.type === "finished") void settle(place, bot, generation, null)
    if (chunk.type === "failed") void settle(place, bot, generation, chunk.message)
  }
}

export async function loadChat(place: PlaceId, bot: number): Promise<void> {
  const key = botKey(place, bot)
  if (isChatBusy(chatOf(key))) return
  const generation = nextGeneration(key)
  patch(key, (previous) => previous)
  try {
    const history = await botHistory(place, bot)
    if (!current(key, generation)) return
    patch(key, (previous) => ({ messages: withNewerEvents(history.messages, previous.messages), live: null, status: "idle", error: null }))
    if (history.replying !== null) await attachChat(place, bot)
  } catch (failure) {
    if (!current(key, generation)) return
    patch(key, (previous) => ({ ...previous, status: "idle", error: `Could not load the conversation: ${String(failure)}` }))
  }
}

export async function attachChat(place: PlaceId, bot: number): Promise<void> {
  const key = botKey(place, bot)
  if (isChatBusy(chatOf(key))) return
  const generation = nextGeneration(key)
  patch(key, (previous) => ({ ...previous, live: [], status: "streaming", error: null }))
  try {
    const running = await subscribeBot(place, bot, chunkHandler(place, bot, generation))
    if (!running && current(key, generation)) await settle(place, bot, generation, null)
  } catch (failure) {
    if (current(key, generation)) await settle(place, bot, generation, String(failure))
  }
}

export function userMessage(outgoing: Outgoing, sentAtMs: number): MessageDto {
  const parts: PartDto[] = []
  if (outgoing.text !== "") parts.push({ type: "text", text: outgoing.text })
  for (const image of outgoing.images) {
    parts.push({ type: "image", mimeType: image.mimeType, data: image.dataBase64, ...(image.name === undefined ? {} : { name: image.name }) })
  }
  for (const item of [...outgoing.videos, ...outgoing.files]) {
    parts.push({
      type: "file",
      mimeType: item.mimeType,
      size: Math.floor((item.dataBase64.length * 3) / 4),
      attachmentId: "",
      ...(item.name === undefined ? {} : { name: item.name }),
    })
  }
  return { role: "user", parts, sentAtMs }
}

export async function sendChat(place: PlaceId, bot: number, outgoing: Outgoing): Promise<void> {
  const key = botKey(place, bot)
  if (isChatBusy(chatOf(key))) throw new Error("the agent is still replying")
  const generation = nextGeneration(key)
  const sent = userMessage(outgoing, Date.now())
  silentTurns.delete(key)
  markBotReplying(place, bot, true)
  patch(key, (previous) => ({ messages: [...previous.messages, sent], live: [], status: "sending", error: null }))
  try {
    await sendToBot(place, bot, outgoing, chunkHandler(place, bot, generation))
  } catch (failure) {
    if (!current(key, generation)) throw failure
    if (chatOf(key).status === "streaming") {
      await settle(place, bot, generation, String(failure))
      return
    }
    silentTurns.add(key)
    markBotReplying(place, bot, false)
    patch(key, (previous) => ({
      ...previous,
      messages: previous.messages.filter((message) => message !== sent),
      live: null,
      status: "idle",
      error: `Could not send: ${String(failure)}`,
    }))
    throw failure
  }
}

export function showChatError(place: PlaceId, bot: number, error: string): void {
  patch(botKey(place, bot), (previous) => ({ ...previous, error }))
}

export function dismissChatError(place: PlaceId, bot: number): void {
  const key = botKey(place, bot)
  if (chatOf(key).error !== null) patch(key, (previous) => ({ ...previous, error: null }))
}

export function forgetChat(place: PlaceId, bot: number): void {
  const key = botKey(place, bot)
  generations.delete(key)
  silentTurns.delete(key)
  if (!chatsStore.get().has(key)) return
  const next = new Map(chatsStore.get())
  next.delete(key)
  chatsStore.set(next)
}

export function receiveReport({ place, bot, message }: BotReport): void {
  const key = botKey(place, bot)
  const replying = botsStore.get().get(place)?.bots.some((listed) => listed.bot.id === bot && listed.replying) ?? false
  if (message.kind !== undefined && INTERNAL_KINDS.has(message.kind) && !replying && !isChatBusy(chatOf(key))) silentTurns.add(key)
  recordBotActivity(place, bot, message.sentAtMs)
  if (!chatsStore.get().has(key)) return
  patch(key, (previous) => ({ ...previous, messages: appendMessage(previous.messages, message) }))
}

export function takeSilentTurn(place: PlaceId, bot: number): boolean {
  return silentTurns.delete(botKey(place, bot))
}

