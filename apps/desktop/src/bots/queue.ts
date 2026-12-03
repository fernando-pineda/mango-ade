import type { FileUIPart } from "ai"
import * as v from "valibot"

import { isSupportedImageMime, isSupportedVideoMime } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import type { BotFileInput, BotImageInput, BotVideoInput } from "./ipc"

export const BOT_QUEUES_STORAGE_KEY = "mango.bot-queues.v1"

export type QueuedBotImage = {
  type: "file"
  mediaType: string
  filename?: string
  url: string
}

export type BotQueueItem = {
  id: string
  text: string
  files: QueuedBotImage[]
  queuedAtMs: number
}

export type BotQueueState = {
  paused: boolean
  items: BotQueueItem[]
}

const EMPTY_QUEUE: BotQueueState = { paused: false, items: [] }

const queuedImageSchema = v.object({
  type: v.literal("file"),
  mediaType: v.string(),
  filename: v.optional(v.string()),
  url: v.string(),
})

const queueItemSchema = v.object({
  id: v.string(),
  text: v.string(),
  files: v.array(queuedImageSchema),
  queuedAtMs: v.number(),
})

const queueStateSchema = v.object({
  paused: v.boolean(),
  items: v.array(queueItemSchema),
})

let nextSequence = 0

export function botQueueKey(place: PlaceId, botId: number): string {
  return `${place}:${String(botId)}`
}

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return (
      error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      /quota/i.test(error.message)
    )
  }
  return error instanceof Error && /quota/i.test(error.message)
}

function normalizeQueueState(state: BotQueueState): BotQueueState | null {
  const items = state.items.filter((item) => item.text.length > 0 || item.files.length > 0)
  if (items.length === 0 && !state.paused) return null
  return { paused: state.paused, items }
}

function loadQueues(): ReadonlyMap<string, BotQueueState> {
  const store = storage()
  if (store === null) return new Map()
  let raw: string | null
  try {
    raw = store.getItem(BOT_QUEUES_STORAGE_KEY)
  } catch {
    return new Map()
  }
  if (raw === null) return new Map()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return new Map()
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return new Map()
  const loaded = new Map<string, BotQueueState>()
  for (const [key, entry] of Object.entries(parsed)) {
    const checked = v.safeParse(queueStateSchema, entry)
    if (!checked.success) continue
    const normalized = normalizeQueueState(checked.output)
    if (normalized !== null) loaded.set(key, normalized)
  }
  return loaded
}

function trySaveQueues(queues: ReadonlyMap<string, BotQueueState>): { ok: true } | { ok: false; quota: boolean } {
  const store = storage()
  if (store === null) return { ok: true }
  try {
    if (queues.size === 0) store.removeItem(BOT_QUEUES_STORAGE_KEY)
    else store.setItem(BOT_QUEUES_STORAGE_KEY, JSON.stringify(Object.fromEntries(queues)))
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, quota: isQuotaError(error) }
  }
}

const botQueuesStore = createStore<ReadonlyMap<string, BotQueueState>>(loadQueues())

function commitQueues(next: ReadonlyMap<string, BotQueueState>): { ok: true } | { ok: false; quota: boolean } {
  const saved = trySaveQueues(next)
  botQueuesStore.set(next)
  return saved
}

function toQueuedAttachments(files: readonly FileUIPart[]): QueuedBotImage[] {
  return files.map((file) => ({
    type: "file",
    mediaType: file.mediaType,
    ...(file.filename !== undefined ? { filename: file.filename } : {}),
    url: file.url,
  }))
}

export function getBotQueue(place: PlaceId, botId: number): BotQueueState {
  return botQueuesStore.get().get(botQueueKey(place, botId)) ?? EMPTY_QUEUE
}

export function useBotQueue(place: PlaceId, botId: number): BotQueueState {
  const key = botQueueKey(place, botId)
  return botQueuesStore.use((current) => current.get(key) ?? EMPTY_QUEUE)
}

export function enqueueBotMessage(
  place: PlaceId,
  botId: number,
  payload: { text: string; files: readonly FileUIPart[] },
): { ok: true; item: BotQueueItem } | { ok: false; error: string } {
  const files = toQueuedAttachments(payload.files)
  if (payload.text.length === 0 && files.length === 0) {
    return { ok: false, error: "Message is empty." }
  }
  const now = Date.now()
  nextSequence += 1
  const item: BotQueueItem = {
    id: `q-${String(now)}-${String(nextSequence)}`,
    text: payload.text,
    files,
    queuedAtMs: now,
  }
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key) ?? EMPTY_QUEUE
  const updated: BotQueueState = {
    paused: existing.paused,
    items: [...existing.items, item],
  }
  const next = new Map(current).set(key, updated)
  const saved = trySaveQueues(next)
  if (!saved.ok && saved.quota && (files.length > 0 || JSON.stringify(item).length > 4096)) {
    return { ok: false, error: "Could not queue message: attached files exceed local storage quota." }
  }
  botQueuesStore.set(next)
  return { ok: true, item }
}

export function peekBotQueue(place: PlaceId, botId: number): BotQueueItem | null {
  return getBotQueue(place, botId).items[0] ?? null
}

export function dequeueBotMessage(place: PlaceId, botId: number): BotQueueItem | null {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key)
  if (existing === undefined || existing.items.length === 0) return null
  const [first, ...rest] = existing.items
  if (first === undefined) return null
  const next = new Map(current)
  const normalized = normalizeQueueState({ paused: existing.paused, items: rest })
  if (normalized === null) next.delete(key)
  else next.set(key, normalized)
  commitQueues(next)
  return first
}

export function requeueFrontBotMessage(place: PlaceId, botId: number, item: BotQueueItem): void {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key) ?? EMPTY_QUEUE
  if (existing.items.some((entry) => entry.id === item.id)) return
  const next = new Map(current).set(key, {
    paused: existing.paused,
    items: [item, ...existing.items],
  })
  commitQueues(next)
}

export function removeBotQueueItem(place: PlaceId, botId: number, itemId: string): void {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key)
  if (existing === undefined) return
  const remaining = existing.items.filter((item) => item.id !== itemId)
  if (remaining.length === existing.items.length) return
  const next = new Map(current)
  const normalized = normalizeQueueState({ paused: existing.paused, items: remaining })
  if (normalized === null) next.delete(key)
  else next.set(key, normalized)
  commitQueues(next)
}

export function clearBotQueue(place: PlaceId, botId: number): void {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  if (!current.has(key)) return
  const next = new Map(current)
  next.delete(key)
  commitQueues(next)
}

export function clearPlaceBotQueues(place: PlaceId): void {
  const prefix = `${place}:`
  const current = botQueuesStore.get()
  let changed = false
  const next = new Map(current)
  for (const key of current.keys()) {
    if (key.startsWith(prefix)) {
      next.delete(key)
      changed = true
    }
  }
  if (changed) commitQueues(next)
}

export function pauseBotQueue(place: PlaceId, botId: number): void {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key) ?? EMPTY_QUEUE
  if (existing.paused || existing.items.length === 0) return
  commitQueues(new Map(current).set(key, { paused: true, items: existing.items }))
}

export function resumeBotQueue(place: PlaceId, botId: number): void {
  const key = botQueueKey(place, botId)
  const current = botQueuesStore.get()
  const existing = current.get(key)
  if (existing === undefined || !existing.paused) return
  const next = new Map(current)
  const normalized = normalizeQueueState({ paused: false, items: existing.items })
  if (normalized === null) next.delete(key)
  else next.set(key, normalized)
  commitQueues(next)
}

function toMediaInputs(
  files: readonly QueuedBotImage[],
  matches: (mediaType: string) => boolean,
): BotImageInput[] {
  const marker = ";base64,"
  return files.flatMap((file) => {
    if (!matches(file.mediaType)) return []
    const index = file.url.indexOf(marker)
    return [
      {
        mimeType: file.mediaType,
        ...(file.filename !== undefined ? { name: file.filename } : {}),
        dataBase64: index >= 0 ? file.url.slice(index + marker.length) : file.url,
      },
    ]
  })
}

export function toBotImageInputs(files: readonly QueuedBotImage[]): BotImageInput[] {
  return toMediaInputs(files, isSupportedImageMime)
}

export function toBotVideoInputs(files: readonly QueuedBotImage[]): BotVideoInput[] {
  return toMediaInputs(files, isSupportedVideoMime)
}

export function toBotFileInputs(files: readonly QueuedBotImage[]): BotFileInput[] {
  return toMediaInputs(files, (mediaType) => !isSupportedImageMime(mediaType) && !isSupportedVideoMime(mediaType))
}

const mountedBotChatCounts = new Map<string, number>()
const dispatchingBotsStore = createStore<ReadonlySet<string>>(new Set())

export function registerActiveBotChat(place: PlaceId, botId: number): () => void {
  const key = botQueueKey(place, botId)
  mountedBotChatCounts.set(key, (mountedBotChatCounts.get(key) ?? 0) + 1)
  return () => {
    const remaining = (mountedBotChatCounts.get(key) ?? 1) - 1
    if (remaining <= 0) mountedBotChatCounts.delete(key)
    else mountedBotChatCounts.set(key, remaining)
  }
}

export function isBotChatMounted(place: PlaceId, botId: number): boolean {
  return (mountedBotChatCounts.get(botQueueKey(place, botId)) ?? 0) > 0
}

export function isBotDispatching(place: PlaceId, botId: number): boolean {
  return dispatchingBotsStore.get().has(botQueueKey(place, botId))
}

export function useBotDispatching(place: PlaceId, botId: number): boolean {
  const key = botQueueKey(place, botId)
  return dispatchingBotsStore.use((current) => current.has(key))
}

export function claimBotDispatch(place: PlaceId, botId: number): boolean {
  const key = botQueueKey(place, botId)
  const current = dispatchingBotsStore.get()
  if (current.has(key)) return false
  const next = new Set(current)
  next.add(key)
  dispatchingBotsStore.set(next)
  return true
}

export function releaseBotDispatch(place: PlaceId, botId: number): void {
  const key = botQueueKey(place, botId)
  const current = dispatchingBotsStore.get()
  if (!current.has(key)) return
  const next = new Set(current)
  next.delete(key)
  dispatchingBotsStore.set(next)
}
