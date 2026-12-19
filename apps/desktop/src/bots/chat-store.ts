import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import {
  appendMessage,
  applyChunk,
  editedMessage,
  isLastChunk,
  messageText,
  removedGeneration,
  rewindMessages,
  sinceLatestBoundary,
  updateGenerations,
  withBoundary,
  withGeneration,
  withNewerEvents,
} from "./chat-model"
import { dropFromGallery, upsertGallery } from "./generations"
import {
  botHistory,
  editBotMessage,
  queueBotMessage,
  sendToBot,
  steerQueuedBotMessage,
  subscribeBot,
  unqueueBotMessage,
  type BotLiveEvent,
  type BotReport,
  type ChunkDto,
  type GenerationDto,
  type MediaInput,
  type MessageDto,
  type Outgoing,
  type PartDto,
  type QueuedDto,
} from "./ipc"
import { receiveGroupCleared, receiveGroupMessage, receiveGroupTurn } from "./group-chat-store"
import { botKey, botsStore, markBotReplying, publishBotNotice, recordBotActivity, refreshBots } from "./store"

export type ChatStatus = "loading" | "idle" | "sending" | "streaming"

export type BotChatState = {
  messages: readonly MessageDto[]
  live: readonly PartDto[] | null
  status: ChatStatus
  error: string | null
  queue: readonly QueuedDto[]
  side: readonly QueuedDto[]
  stale: boolean
}

export const EMPTY_CHAT: BotChatState = { messages: [], live: null, status: "loading", error: null, queue: [], side: [], stale: false }

export const chatsStore = createStore<ReadonlyMap<string, BotChatState>>(new Map())

const generations = new Map<string, number>()
const pendingSent = new Map<string, MessageDto>()
const resuming = new Set<string>()
const watched = new Map<string, number>()
const fetching = new Set<string>()
const startedWhileFetching = new Set<string>()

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

function listedReplying(place: PlaceId, bot: number): boolean {
  return botsStore.get().get(place)?.bots.some((listed) => listed.bot.id === bot && listed.replying) ?? false
}

export function queuesNext(place: PlaceId, bot: number): boolean {
  const chat = chatOf(botKey(place, bot))
  return isChatBusy(chat) || chat.queue.length > 0 || listedReplying(place, bot)
}

function merged(key: string, history: readonly MessageDto[], previous: readonly MessageDto[]): MessageDto[] {
  const optimistic = pendingSent.get(key)
  return sinceLatestBoundary(
    withNewerEvents(
      history,
      previous.filter((message) => message !== optimistic),
    ),
  )
}

export function watchChat(place: PlaceId, bot: number): () => void {
  const key = botKey(place, bot)
  watched.set(key, (watched.get(key) ?? 0) + 1)
  return () => {
    const left = (watched.get(key) ?? 1) - 1
    if (left > 0) watched.set(key, left)
    else watched.delete(key)
  }
}

async function fetchHistory(key: string, place: PlaceId, bot: number): ReturnType<typeof botHistory> {
  fetching.add(key)
  startedWhileFetching.delete(key)
  try {
    return await botHistory(place, bot)
  } finally {
    fetching.delete(key)
  }
}

function replyingNow(key: string, replying: readonly PartDto[] | null): boolean {
  return startedWhileFetching.delete(key) || replying !== null
}

async function reloadAfterTurn(place: PlaceId, bot: number, generation: number, error: string | null, deferFailure: boolean): Promise<void> {
  const key = botKey(place, bot)
  void refreshBots(place)
  try {
    const history = await fetchHistory(key, place, bot)
    if (!current(key, generation)) return
    patch(key, (previous) => ({ messages: merged(key, history.messages, previous.messages), live: null, status: "idle", error, queue: history.queue, side: history.side, stale: false }))
    pendingSent.delete(key)
    if (replyingNow(key, history.replying)) void attachChat(place, bot)
  } catch (failure) {
    if (!current(key, generation)) return
    patch(key, (previous) => ({ ...previous, live: null, status: "idle", error: deferFailure ? null : (error ?? String(failure)), stale: deferFailure }))
  }
}

function settle(place: PlaceId, bot: number, generation: number, error: string | null): Promise<void> {
  recordBotActivity(place, bot, Date.now())
  return reloadAfterTurn(place, bot, generation, error, false)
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
    if (chunk.type === "disconnected") void reloadAfterTurn(place, bot, generation, null, true)
  }
}

export async function loadChat(place: PlaceId, bot: number): Promise<void> {
  const key = botKey(place, bot)
  if (isChatBusy(chatOf(key))) return
  const generation = nextGeneration(key)
  patch(key, (previous) => previous)
  try {
    const history = await fetchHistory(key, place, bot)
    if (!current(key, generation)) return
    patch(key, (previous) => ({ messages: merged(key, history.messages, previous.messages), live: null, status: "idle", error: null, queue: history.queue, side: history.side, stale: false }))
    pendingSent.delete(key)
    if (replyingNow(key, history.replying)) await attachChat(place, bot)
  } catch (failure) {
    if (!current(key, generation)) return
    patch(key, (previous) => ({ ...previous, status: "idle", error: `Could not load the conversation: ${String(failure)}` }))
  }
}

export function resumeChat(place: PlaceId, bot: number): void {
  const key = botKey(place, bot)
  const chat = chatOf(key)
  if (!chat.stale || isChatBusy(chat) || resuming.has(key)) return
  resuming.add(key)
  void reloadAfterTurn(place, bot, nextGeneration(key), null, true).finally(() => {
    resuming.delete(key)
  })
}

export async function attachChat(place: PlaceId, bot: number): Promise<void> {
  const key = botKey(place, bot)
  if (isChatBusy(chatOf(key))) return
  const generation = nextGeneration(key)
  patch(key, (previous) => ({ ...previous, live: [], status: "streaming", error: null }))
  let running: boolean
  try {
    running = await subscribeBot(place, bot, chunkHandler(place, bot, generation))
  } catch (failure) {
    if (current(key, generation)) await settle(place, bot, generation, String(failure))
    return
  }
  if (!running) {
    if (current(key, generation)) await settle(place, bot, generation, null)
    return
  }
  try {
    const history = await botHistory(place, bot)
    if (current(key, generation) && isChatBusy(chatOf(key))) {
      patch(key, (previous) => ({ ...previous, messages: merged(key, history.messages, previous.messages), queue: history.queue, side: history.side }))
    }
  } catch (failure) {
    if (current(key, generation)) patch(key, (previous) => ({ ...previous, error: `Could not load the conversation: ${String(failure)}` }))
  }
}

export function userMessage(outgoing: Outgoing, sentAtMs: number): MessageDto {
  const parts: PartDto[] = []
  if (outgoing.reply !== undefined) parts.push({ type: "reply", ...outgoing.reply })
  if (outgoing.text !== "") parts.push({ type: "text", text: outgoing.text })
  const named = (item: MediaInput) => (item.name === undefined ? {} : { name: item.name })
  const chip = (item: MediaInput): PartDto => ({
    type: "file",
    mimeType: item.mimeType,
    size: "upload" in item ? item.size : Math.floor((item.dataBase64.length * 3) / 4),
    attachmentId: "",
    ...named(item),
  })
  for (const image of outgoing.images) {
    parts.push("dataBase64" in image ? { type: "image", mimeType: image.mimeType, data: image.dataBase64, ...named(image) } : chip(image))
  }
  for (const item of [...outgoing.videos, ...outgoing.files]) parts.push(chip(item))
  return { role: "user", parts, sentAtMs }
}

type TurnStart = {
  sent: MessageDto
  messagesBefore: (messages: readonly MessageDto[]) => readonly MessageDto[]
  request: (onChunk: (chunk: ChunkDto) => void) => Promise<void>
  failure: string
}

async function startTurn(place: PlaceId, bot: number, { sent, messagesBefore, request, failure: label }: TurnStart): Promise<void> {
  const key = botKey(place, bot)
  const before = chatOf(key)
  const generation = nextGeneration(key)
  pendingSent.set(key, sent)
  markBotReplying(place, bot, true)
  patch(key, (previous) => ({ ...previous, messages: [...messagesBefore(previous.messages), sent], live: [], status: "sending", error: null }))
  try {
    await request(chunkHandler(place, bot, generation))
  } catch (failure) {
    if (!current(key, generation)) throw failure
    if (chatOf(key).status === "streaming") {
      await settle(place, bot, generation, String(failure))
      return
    }
    pendingSent.delete(key)
    markBotReplying(place, bot, false)
    patch(key, (previous) => ({
      ...previous,
      messages: withNewerEvents(before.messages, previous.messages.filter((message) => message !== sent)),
      live: null,
      status: "idle",
      error: `${label}: ${String(failure)}`,
    }))
    if (isChatBusy(before)) void attachChat(place, bot)
    throw failure
  }
}

export async function sendChat(place: PlaceId, bot: number, outgoing: Outgoing): Promise<void> {
  if (isChatBusy(chatOf(botKey(place, bot)))) throw new Error("the agent is still replying")
  await startTurn(place, bot, {
    sent: userMessage(outgoing, Date.now()),
    messagesBefore: (messages) => messages,
    request: (onChunk) => sendToBot(place, bot, outgoing, onChunk),
    failure: "Could not send",
  })
}

export function deliverChat(place: PlaceId, bot: number, outgoing: Outgoing): Promise<void> {
  return queuesNext(place, bot) ? queueChat(place, bot, outgoing, false) : sendChat(place, bot, outgoing)
}

export async function editChatMessage(place: PlaceId, bot: number, messageId: number, text: string): Promise<void> {
  const original = chatOf(botKey(place, bot)).messages.find((message) => message.id === messageId)
  if (original === undefined) throw new Error("that message is no longer in the chat")
  await startTurn(place, bot, {
    sent: editedMessage(original, text, Date.now()),
    messagesBefore: (messages) => rewindMessages(messages, messageId),
    request: (onChunk) => editBotMessage(place, bot, messageId, text, onChunk),
    failure: "Could not edit",
  })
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
  startedWhileFetching.delete(key)
  pendingSent.delete(key)
  resuming.delete(key)
  if (!chatsStore.get().has(key)) return
  const next = new Map(chatsStore.get())
  next.delete(key)
  chatsStore.set(next)
}

function receiveSideMessage(key: string, message: MessageDto): void {
  patch(key, (previous) => {
    const answered = message.role === "user" ? previous.side.findIndex((item) => item.queuedAtMs === message.sentAtMs && item.text === messageText(message)) : -1
    return {
      ...previous,
      messages: appendMessage(previous.messages, message),
      side: answered < 0 ? previous.side : previous.side.filter((_, index) => index !== answered),
    }
  })
}

function receiveMessage(key: string, message: MessageDto): void {
  if (message.side === true) {
    receiveSideMessage(key, message)
    return
  }
  const chat = chatOf(key)
  const optimistic = pendingSent.get(key)
  if (message.role === "user" && optimistic !== undefined && messageText(optimistic) === messageText(message)) {
    pendingSent.delete(key)
    patch(key, (previous) => ({ ...previous, messages: previous.messages.map((existing) => (existing === optimistic ? message : existing)) }))
    return
  }
  if (message.role === "assistant" && isChatBusy(chat)) return
  patch(key, (previous) => ({ ...previous, messages: appendMessage(previous.messages, message) }))
}

function receiveRewound(place: PlaceId, bot: number, fromId: number): void {
  const key = botKey(place, bot)
  const optimistic = pendingSent.get(key)
  if (optimistic === undefined) nextGeneration(key)
  patch(key, (previous) => ({
    ...previous,
    messages: rewindMessages(previous.messages, fromId, optimistic),
    ...(optimistic === undefined ? { live: null, status: "idle" as const } : {}),
  }))
  if (optimistic === undefined) void loadChat(place, bot)
}

function receiveTurn(place: PlaceId, bot: number, replying: boolean): void {
  if (!replying && listedReplying(place, bot)) recordBotActivity(place, bot, Date.now())
  markBotReplying(place, bot, replying)
  const key = botKey(place, bot)
  if (!replying) {
    startedWhileFetching.delete(key)
    return
  }
  if (!watched.has(key)) return
  if (fetching.has(key)) startedWhileFetching.add(key)
  else if (chatsStore.get().has(key) && !isChatBusy(chatOf(key))) void attachChat(place, bot)
}

function patchGeneration(place: PlaceId, bot: number, id: number, change: (generation: GenerationDto) => GenerationDto): void {
  const key = botKey(place, bot)
  if (!chatsStore.get().has(key)) return
  patch(key, (previous) => {
    const messages = updateGenerations(previous.messages, id, change)
    const live = previous.live?.some((part) => part.type === "generation" && part.generation.id === id) ? applyGenerationTo(previous.live, id, change) : previous.live
    return messages === previous.messages && live === previous.live ? previous : { ...previous, messages, live }
  })
}

function applyGenerationTo(parts: readonly PartDto[], id: number, change: (generation: GenerationDto) => GenerationDto): PartDto[] {
  const current = parts.find((part): part is Extract<PartDto, { type: "generation" }> => part.type === "generation" && part.generation.id === id)
  return current === undefined ? [...parts] : withGeneration(parts, change(current.generation))
}

export function applyGeneration(place: PlaceId, bot: number, generation: GenerationDto): void {
  upsertGallery(place, bot, generation)
  patchGeneration(place, bot, generation.id, () => generation)
}

export function applyGenerationRemoved(place: PlaceId, bot: number, id: number): void {
  dropFromGallery(place, bot, id)
  patchGeneration(place, bot, id, removedGeneration)
}

function receiveLive(event: BotLiveEvent): void {
  switch (event.type) {
    case "organization":
      void refreshBots(event.place)
      return
    case "group-message":
      receiveGroupMessage(event.place, event.group, event.message)
      return
    case "group-turn":
      receiveGroupTurn(event.place, event.group, event.bot, event.replying)
      return
    case "group-cleared":
      receiveGroupCleared(event.place, event.group)
      return
  }
  const key = botKey(event.place, event.bot)
  if (event.type === "turn") {
    receiveTurn(event.place, event.bot, event.replying)
    return
  }
  if (event.type === "notified") {
    publishBotNotice({ place: event.place, bot: event.bot, outcome: event.outcome, detail: event.detail })
    return
  }
  if (event.type === "generation") {
    applyGeneration(event.place, event.bot, event.generation)
    return
  }
  if (event.type === "generation-removed") {
    applyGenerationRemoved(event.place, event.bot, event.id)
    return
  }
  if (!chatsStore.get().has(key)) return
  if (event.type === "message") receiveMessage(key, event.message)
  else if (event.type === "rewound") receiveRewound(event.place, event.bot, event.fromId)
  else if (event.type === "side") patch(key, (previous) => ({ ...previous, side: event.pending }))
  else patch(key, (previous) => ({ ...previous, queue: event.queue }))
}

export async function queueChat(place: PlaceId, bot: number, outgoing: Outgoing, steer: boolean): Promise<void> {
  try {
    await queueBotMessage(place, bot, outgoing, steer)
  } catch (failure) {
    showChatError(place, bot, `Could not ${steer ? "steer" : "queue"}: ${String(failure)}`)
    throw failure
  }
}

export async function unqueueChat(place: PlaceId, bot: number, id: number): Promise<void> {
  try {
    await unqueueBotMessage(place, bot, id)
  } catch (failure) {
    showChatError(place, bot, `Could not remove the queued message: ${String(failure)}`)
  }
}

export async function steerQueuedChat(place: PlaceId, bot: number, id: number): Promise<void> {
  try {
    await steerQueuedBotMessage(place, bot, id)
  } catch (failure) {
    showChatError(place, bot, `Could not steer: ${String(failure)}`)
  }
}

export function receiveReport(event: BotReport | BotLiveEvent): void {
  if ("type" in event) {
    receiveLive(event)
    return
  }
  const { place, bot, message } = event
  const key = botKey(place, bot)
  recordBotActivity(place, bot, message.sentAtMs)
  if (!chatsStore.get().has(key)) return
  patch(key, (previous) => ({
    ...previous,
    messages: message.kind === "compaction" || message.kind === "clear" ? withBoundary(previous.messages, message, pendingSent.get(key)) : appendMessage(previous.messages, message),
  }))
}
