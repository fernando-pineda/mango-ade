import type { AvatarState } from "open-bot-avatar"
import * as v from "valibot"

import { isSupportedImageMime, isSupportedVideoMime } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { prunePinnedBots } from "@/state/workspace"

import { appendReport, historyToUi, storedMessageToUi, type UiHistory } from "./chunks"
import { clearBotDraft } from "./drafts"
import {
  botHistory,
  botProviders,
  checkBotProviders,
  deleteBot,
  listBots,
  onBotReport,
  sendToBot,
  setBotProviderEnabled,
  type Bot,
  type BotChunk,
  type BotReportEvent,
  type ListedBot,
  type Provider,
  type StoredMessage,
} from "./ipc"
import {
  claimBotDispatch,
  clearBotQueue,
  dequeueBotMessage,
  getBotQueue,
  isBotChatMounted,
  pauseBotQueue,
  releaseBotDispatch,
  requeueFrontBotMessage,
  toBotFileInputs,
  toBotImageInputs,
  toBotVideoInputs,
  type BotQueueItem,
} from "./queue"

export const BOTS_INTERVAL_MS = 1500
export const MOBILE_BOTS_ACTIVE_INTERVAL_MS = 5_000
export const MOBILE_BOTS_IDLE_INTERVAL_MS = 15_000
export const BOT_SEEN_STORAGE_KEY = "mango.bot-seen.v1"
export const BOT_ACTIVITY_STORAGE_KEY = "mango.bot-activity.v1"

export type PlaceBots = {
  bots: readonly ListedBot[]
  providers: readonly Provider[] | null
  error: string | null
  providersError: string | null
}

export type ShownBot = { place: PlaceId; bot: number }

export type AggregatedBotEntry = {
  place: PlaceId
  placeLabel: string
  listed: ListedBot
}

export type BotEditor = { place: PlaceId | null; bot: Bot | null }

export type BotDeletion = { place: PlaceId; bot: Bot }

export type BotWorkerRequest = { place: PlaceId; bot: Bot }

export const botsStore = createStore<ReadonlyMap<PlaceId, PlaceBots>>(new Map())

export const shownBotStore = createStore<ShownBot | null>(null)

export const botEditorStore = createStore<BotEditor | null>(null)

export const botDeletionStore = createStore<BotDeletion | null>(null)

export const botWorkerStore = createStore<BotWorkerRequest | null>(null)

export const chatRevisionStore = createStore<number>(0)

export const botAvatarStateStore = createStore<ReadonlyMap<string, AvatarState>>(new Map())

export const botHistoryStore = createStore<ReadonlyMap<string, UiHistory>>(new Map())

const timestampMapSchema = v.record(v.string(), v.number())

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function loadTimestamps(key: string): Readonly<Record<string, number>> {
  const store = storage()
  if (store === null) return {}
  let raw: string | null
  try {
    raw = store.getItem(key)
  } catch {
    return {}
  }
  if (raw === null) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  const checked = v.safeParse(timestampMapSchema, parsed)
  if (!checked.success) return {}
  const entries: [string, number][] = []
  for (const [entryKey, value] of Object.entries(checked.output)) {
    if (Number.isFinite(value) && value > 0) entries.push([entryKey, value])
  }
  return Object.fromEntries(entries)
}

function saveTimestamps(key: string, next: Readonly<Record<string, number>>): void {
  const store = storage()
  if (store === null) return
  try {
    if (Object.keys(next).length === 0) store.removeItem(key)
    else store.setItem(key, JSON.stringify(next))
  } catch {
    void 0
  }
}

export const botSeenStore = createStore<Readonly<Record<string, number>>>(
  loadTimestamps(BOT_SEEN_STORAGE_KEY),
  (next) => {
    saveTimestamps(BOT_SEEN_STORAGE_KEY, next)
  },
)

export const botActivityStore = createStore<Readonly<Record<string, number>>>(
  loadTimestamps(BOT_ACTIVITY_STORAGE_KEY),
  (next) => {
    saveTimestamps(BOT_ACTIVITY_STORAGE_KEY, next)
  },
)

const historySeqs = new Map<string, number>()

export function isNavigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true
  const onLine: unknown = navigator.onLine
  return onLine !== false
}

export function isPlaceOnline(place: PlaceId): boolean {
  if (!isNavigatorOnline()) return false
  const snapshot = placesStore.get().places.find((known) => known.place === place)
  return snapshot === undefined || snapshot.status.kind === "connected"
}

export function botKey(place: PlaceId, bot: number): string {
  return `${place}:${String(bot)}`
}

export function getBotLastActivityMs(place: PlaceId, bot: number): number {
  return botActivityStore.get()[botKey(place, bot)] ?? 0
}

export function recordBotActivity(place: PlaceId, bot: number, activityMs: number): void {
  if (!Number.isFinite(activityMs) || activityMs <= 0) return
  const key = botKey(place, bot)
  const current = botActivityStore.get()
  if ((current[key] ?? 0) >= activityMs) return
  botActivityStore.set({ ...current, [key]: activityMs })
}

function bumpBotActivity(place: PlaceId, bot: number, now = Date.now()): void {
  recordBotActivity(place, bot, Math.max(now, getBotLastActivityMs(place, bot) + 1))
}

export function markBotSeen(place: PlaceId, bot: number, lastActivityMs: number = getBotLastActivityMs(place, bot)): void {
  if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return
  const key = botKey(place, bot)
  const current = botSeenStore.get()
  if ((current[key] ?? 0) >= lastActivityMs) return
  botSeenStore.set({ ...current, [key]: lastActivityMs })
}

export function isBotUnseen(
  place: PlaceId,
  bot: number,
  open: boolean,
  activity: Readonly<Record<string, number>> = botActivityStore.get(),
  seen: Readonly<Record<string, number>> = botSeenStore.get(),
): boolean {
  if (open) return false
  const key = botKey(place, bot)
  return (activity[key] ?? 0) > (seen[key] ?? 0)
}

export function resetBotActivityAndSeen(): void {
  botActivityStore.set({})
  botSeenStore.set({})
}

function deleteTimestampKey(store: typeof botActivityStore, key: string): void {
  const current = store.get()
  if (!(key in current)) return
  store.set(Object.fromEntries(Object.entries(current).filter(([entryKey]) => entryKey !== key)))
}

function pruneRecordForPlace(
  record: Readonly<Record<string, number>>,
  place: PlaceId,
  liveIds: ReadonlySet<number>,
): Readonly<Record<string, number>> | null {
  const prefix = `${place}:`
  let changed = false
  const kept: [string, number][] = []
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith(prefix)) {
      const id = Number(key.slice(prefix.length))
      if (!liveIds.has(id)) {
        changed = true
        continue
      }
    }
    kept.push([key, value])
  }
  return changed ? Object.fromEntries(kept) : null
}

function prunePlaceBotTimestamps(place: PlaceId, liveIds: ReadonlySet<number>): void {
  const prunedActivity = pruneRecordForPlace(botActivityStore.get(), place, liveIds)
  if (prunedActivity !== null) botActivityStore.set(prunedActivity)
  const prunedSeen = pruneRecordForPlace(botSeenStore.get(), place, liveIds)
  if (prunedSeen !== null) botSeenStore.set(prunedSeen)
}

function historyActivityMs(history: UiHistory): number {
  let latest = 0
  for (const message of history.messages) {
    const sentAtMs = message.metadata?.sentAtMs
    if (typeof sentAtMs === "number" && Number.isFinite(sentAtMs) && sentAtMs > latest) {
      latest = sentAtMs
    }
  }
  return latest
}

export function setLiveBotAvatarState(place: PlaceId, bot: number, state: AvatarState | null): void {
  const key = botKey(place, bot)
  const current = botAvatarStateStore.get()
  if (state === null) {
    if (!current.has(key)) return
    const next = new Map(current)
    next.delete(key)
    botAvatarStateStore.set(next)
    return
  }
  const previous = current.get(key)
  if (previous === state) return
  botAvatarStateStore.set(new Map(current).set(key, state))
  if (state !== "idle" || previous === "working" || previous === "thinking") {
    bumpBotActivity(place, bot)
  }
}

export function resolveBotAvatarState(
  place: PlaceId,
  bot: number,
  listedReplying: boolean,
  liveMap: ReadonlyMap<string, AvatarState> = botAvatarStateStore.get(),
): AvatarState {
  return liveMap.get(botKey(place, bot)) ?? (listedReplying ? "working" : "idle")
}

export function getCachedBotHistory(place: PlaceId, bot: number): UiHistory | null {
  return botHistoryStore.get().get(botKey(place, bot)) ?? null
}

export function currentBotHistorySeq(place: PlaceId, bot: number): number {
  return historySeqs.get(botKey(place, bot)) ?? 0
}

export function nextBotHistorySeq(place: PlaceId, bot: number): number {
  const key = botKey(place, bot)
  const next = (historySeqs.get(key) ?? 0) + 1
  historySeqs.set(key, next)
  return next
}

export function setCachedBotHistory(place: PlaceId, bot: number, next: UiHistory, expectedSeq?: number): boolean {
  const key = botKey(place, bot)
  if (expectedSeq !== undefined) {
    if (expectedSeq !== (historySeqs.get(key) ?? 0)) return false
  } else {
    nextBotHistorySeq(place, bot)
  }
  const latest = historyActivityMs(next)
  if (latest > 0) recordBotActivity(place, bot, latest)
  const current = botHistoryStore.get()
  const previous = current.get(key)
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(next)) {
    return true
  }
  const updated = new Map(current)
  updated.set(key, next)
  botHistoryStore.set(updated)
  return true
}

export function deleteBotHistory(place: PlaceId, bot: number): void {
  const key = botKey(place, bot)
  nextBotHistorySeq(place, bot)
  const current = botHistoryStore.get()
  if (!current.has(key)) return
  const updated = new Map(current)
  updated.delete(key)
  botHistoryStore.set(updated)
}

export function clearCachedBotHistory(place: PlaceId, bot: number): void {
  deleteBotHistory(place, bot)
}

export function resetBotHistoryCache(): void {
  historySeqs.clear()
  botHistoryStore.set(new Map())
}

function appendCachedBotReport(place: PlaceId, bot: number, report: StoredMessage): void {
  const current = getCachedBotHistory(place, bot)
  if (current === null) return
  const messages = appendReport(current.messages, report)
  if (messages.length === current.messages.length) return
  setCachedBotHistory(place, bot, { ...current, messages })
}
const EMPTY: PlaceBots = { bots: [], providers: null, error: null, providersError: null }

function update(place: PlaceId, change: (previous: PlaceBots) => PlaceBots) {
  const previous = botsStore.get().get(place) ?? EMPTY
  const changed = change(previous)
  if (JSON.stringify(changed) === JSON.stringify(previous)) return
  botsStore.set(new Map(botsStore.get()).set(place, changed))
}

function base64ByteLength(encoded: string): number {
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding)
}

function queuedItemToStoredMessage(item: BotQueueItem): StoredMessage {
  const parts: StoredMessage["parts"] = item.files.map((file) => {
    const marker = ";base64,"
    const index = file.url.indexOf(marker)
    const data = index >= 0 ? file.url.slice(index + marker.length) : file.url
    if (isSupportedVideoMime(file.mediaType)) {
      return {
        type: "video",
        mimeType: file.mediaType,
        ...(file.filename !== undefined ? { name: file.filename } : {}),
        size: base64ByteLength(data),
        data,
      }
    }
    if (isSupportedImageMime(file.mediaType)) {
      return {
        type: "image",
        mimeType: file.mediaType,
        ...(file.filename !== undefined ? { name: file.filename } : {}),
        data,
      }
    }
    return {
      type: "file",
      mimeType: file.mediaType,
      ...(file.filename !== undefined ? { name: file.filename } : {}),
      size: base64ByteLength(data),
      data,
    }
  })
  if (item.text.length > 0) parts.push({ type: "text", text: item.text })
  return {
    role: "user",
    parts,
    sentAtMs: item.queuedAtMs,
  }
}

async function dispatchQueuedInBackground(place: PlaceId, bot: number): Promise<void> {
  if (!isPlaceOnline(place) || !claimBotDispatch(place, bot)) return
  try {
    const latest = await botHistory(place, bot)
    setCachedBotHistory(place, bot, historyToUi(latest))
    if (!isPlaceOnline(place) || latest.replying !== null || isBotChatMounted(place, bot)) return
    const queue = getBotQueue(place, bot)
    if (queue.paused || queue.items.length === 0) return
    const next = dequeueBotMessage(place, bot)
    if (next === null) return

    setLiveBotAvatarState(place, bot, "working")
    const existing = getCachedBotHistory(place, bot)
    if (existing !== null) {
      setCachedBotHistory(place, bot, {
        messages: [...existing.messages, storedMessageToUi(queuedItemToStoredMessage(next), next.id)],
        replying: null,
      })
    }

    const streamState = { sawChunk: false, chunkFailed: false }
    try {
      let failureMessage = "The bot turn failed."
      const images = toBotImageInputs(next.files)
      const videos = toBotVideoInputs(next.files)
      const files = toBotFileInputs(next.files)
      const onChunk = (chunk: BotChunk) => {
        streamState.sawChunk = true
        if (chunk.type === "failed") {
          streamState.chunkFailed = true
          failureMessage = chunk.message
        }
      }
      if (videos.length > 0 || files.length > 0) {
        await sendToBot(place, bot, next.text, images, onChunk, videos, files)
      } else {
        await sendToBot(place, bot, next.text, images, onChunk)
      }
      if (streamState.chunkFailed) {
        pauseBotQueue(place, bot)
        emitBotFailure(place, bot, failureMessage)
      }
    } catch (failure: unknown) {
      if (!streamState.sawChunk) requeueFrontBotMessage(place, bot, next)
      if (isPlaceOnline(place)) {
        pauseBotQueue(place, bot)
        emitBotFailure(place, bot, failure instanceof Error ? failure.message : String(failure))
      }
    } finally {
      if (!isBotChatMounted(place, bot)) setLiveBotAvatarState(place, bot, null)
      try {
        const settled = await botHistory(place, bot)
        setCachedBotHistory(place, bot, historyToUi(settled))
      } catch {
        void 0
      }
    }
  } catch {
    return
  } finally {
    releaseBotDispatch(place, bot)
    if (isPlaceOnline(place)) void refreshBots(place)
  }
}

export function processBackgroundBotQueues(place: PlaceId): void {
  if (!isPlaceOnline(place)) return
  const bots = botsStore.get().get(place)?.bots ?? []
  for (const listed of bots) {
    if (listed.replying) continue
    if (isBotChatMounted(place, listed.bot.id)) continue
    const queue = getBotQueue(place, listed.bot.id)
    if (queue.paused || queue.items.length === 0) continue
    void dispatchQueuedInBackground(place, listed.bot.id)
  }
}

function sameListedBots(previous: readonly ListedBot[], next: readonly ListedBot[]): boolean {
  if (previous.length !== next.length) return false
  return JSON.stringify(previous) === JSON.stringify(next)
}

export async function refreshBots(place: PlaceId) {
  try {
    const previousState = botsStore.get().get(place)
    const previous = previousState?.bots ?? []
    const previousReplying = new Map(previous.map((entry) => [entry.bot.id, entry.replying]))
    const bots = await listBots(place)
    for (const listed of bots) {
      const wasReplying = previousReplying.get(listed.bot.id)
      if ((listed.replying && wasReplying !== true) || (!listed.replying && wasReplying === true)) {
        bumpBotActivity(place, listed.bot.id)
      }
    }
    const liveIds = new Set(bots.map((listed) => listed.bot.id))
    prunePlaceBotTimestamps(place, liveIds)
    prunePinnedBots(place, liveIds)
    if (previousState === undefined || previousState.error !== null || !sameListedBots(previous, bots)) {
      update(place, (state) => ({ ...state, bots, error: null }))
    }
    processBackgroundBotQueues(place)
  } catch (failure) {
    const message = String(failure)
    if (botsStore.get().get(place)?.error !== message) {
      update(place, (state) => ({ ...state, error: message }))
    }
  }
}

export async function loadProviders(place: PlaceId) {
  try {
    const providers = await botProviders(place)
    update(place, (previous) => ({ ...previous, providers, providersError: null }))
  } catch (failure) {
    update(place, (previous) => ({ ...previous, providersError: `Could not load the providers: ${String(failure)}` }))
  }
}

export async function checkProviders(place: PlaceId) {
  try {
    const providers = await checkBotProviders(place)
    update(place, (previous) => ({ ...previous, providers, providersError: null }))
  } catch (failure) {
    update(place, (previous) => ({ ...previous, providersError: `Could not check the providers: ${String(failure)}` }))
  }
}

export async function setProviderEnabled(place: PlaceId, provider: string, enabled: boolean) {
  const providers = await setBotProviderEnabled(place, provider, enabled)
  update(place, (previous) => ({ ...previous, providers, providersError: null }))
}

export function usableProviders(providers: readonly Provider[]): readonly Provider[] {
  return providers.filter((provider) => provider.status.state === "ready")
}

export function keepPlaces(places: readonly PlaceId[]) {
  const current = botsStore.get()
  if (![...current.keys()].every((place) => places.includes(place))) {
    botsStore.set(new Map([...current].filter(([place]) => places.includes(place))))
  }
  const history = botHistoryStore.get()
  const staleKeys = [...history.keys()].filter((key) => !places.some((place) => key.startsWith(`${place}:`)))
  if (staleKeys.length > 0) {
    const updated = new Map(history)
    for (const key of staleKeys) {
      updated.delete(key)
      historySeqs.set(key, (historySeqs.get(key) ?? 0) + 1)
    }
    botHistoryStore.set(updated)
  }
}

function isShown(place: PlaceId, bot: number): boolean {
  const shown = shownBotStore.get()
  return viewStore.get() === "bots" && shown?.place === place && shown.bot === bot
}

export function aggregateBots(
  places: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, PlaceBots> = botsStore.get(),
): AggregatedBotEntry[] {
  return places
    .filter((snapshot) => snapshot.status.kind === "connected")
    .flatMap((snapshot) =>
      (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => ({
        place: snapshot.place,
        placeLabel: snapshot.label,
        listed,
      })),
    )
}

export function resolveBotTarget(
  places: readonly PlaceSnapshot[],
  target: string,
  byPlace: ReadonlyMap<PlaceId, PlaceBots> = botsStore.get(),
): AggregatedBotEntry | null {
  const trimmed = target.trim()
  if (trimmed === "") return null
  const entries = aggregateBots(places, byPlace)
  const colon = trimmed.indexOf(":")
  if (colon >= 0) {
    const placeToken = trimmed.slice(0, colon).trim().toLowerCase()
    const botToken = trimmed.slice(colon + 1).trim()
    if (placeToken === "" || botToken === "") return null
    const inPlace = entries.filter(
      (entry) => entry.place.toLowerCase() === placeToken || entry.placeLabel.toLowerCase() === placeToken,
    )
    const numeric = /^\d+$/.test(botToken) ? Number(botToken) : null
    if (numeric !== null) {
      return inPlace.find((entry) => entry.listed.bot.id === numeric) ?? null
    }
    const byName = inPlace.filter((entry) => entry.listed.bot.spec.name.toLowerCase() === botToken.toLowerCase())
    return byName.length === 1 ? (byName[0] ?? null) : null
  }
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed)
    const localMatch = entries.find((entry) => entry.place === "local" && entry.listed.bot.id === numeric)
    if (localMatch !== undefined) return localMatch
    const anyMatch = entries.filter((entry) => entry.listed.bot.id === numeric)
    return anyMatch.length === 1 ? (anyMatch[0] ?? null) : null
  }
  const byName = entries.filter((entry) => entry.listed.bot.spec.name.toLowerCase() === trimmed.toLowerCase())
  return byName.length === 1 ? (byName[0] ?? null) : null
}

export async function refreshAllBots(places: readonly PlaceId[]): Promise<void> {
  await Promise.all(places.map((place) => refreshBots(place)))
}

export function showBot(place: PlaceId, bot: number) {
  shownBotStore.set({ place, bot })
  viewStore.set("bots")
  markBotSeen(place, bot)
}

export function openBotTarget(
  places: readonly PlaceSnapshot[],
  target: string,
  byPlace: ReadonlyMap<PlaceId, PlaceBots> = botsStore.get(),
): AggregatedBotEntry | null {
  const entry = resolveBotTarget(places, target, byPlace)
  if (entry === null) return null
  showBot(entry.place, entry.listed.bot.id)
  return entry
}

export async function removeBot(place: PlaceId, bot: number) {
  await deleteBot(place, bot)
  const key = botKey(place, bot)
  clearBotDraft(place, bot)
  clearBotQueue(place, bot)
  deleteBotHistory(place, bot)
  setLiveBotAvatarState(place, bot, null)
  deleteTimestampKey(botActivityStore, key)
  deleteTimestampKey(botSeenStore, key)
  if (isShown(place, bot)) viewStore.set("terminals")
  await refreshBots(place)
}

type ReportSubscriber = (message: StoredMessage) => void
type AllReportSubscriber = (report: BotReportEvent) => void
export type BotFailureEvent = { place: PlaceId; bot: number; message: string }
type FailureSubscriber = (failure: BotFailureEvent) => void

const reportSubscribers = new Map<string, Set<ReportSubscriber>>()
const allReportSubscribers = new Set<AllReportSubscriber>()
const failureSubscribers = new Set<FailureSubscriber>()

export function emitBotFailure(place: PlaceId, bot: number, message: string): void {
  const failure: BotFailureEvent = { place, bot, message }
  for (const listener of failureSubscribers) listener(failure)
}

export function subscribeBotFailures(listener: FailureSubscriber): () => void {
  failureSubscribers.add(listener)
  return () => {
    failureSubscribers.delete(listener)
  }
}

export function subscribeAllBotReports(listener: AllReportSubscriber): () => void {
  allReportSubscribers.add(listener)
  return () => {
    allReportSubscribers.delete(listener)
  }
}

export function dispatchBotReport(report: BotReportEvent) {
  recordBotActivity(report.place, report.bot, report.message.sentAtMs)
  appendCachedBotReport(report.place, report.bot, report.message)
  for (const listener of allReportSubscribers) listener(report)
  const listeners = reportSubscribers.get(botKey(report.place, report.bot))
  if (!listeners) return
  for (const listener of listeners) listener(report.message)
}

export function subscribeBotReport(place: PlaceId, bot: number, listener: ReportSubscriber): () => void {
  const key = botKey(place, bot)
  let set = reportSubscribers.get(key)
  if (!set) {
    set = new Set()
    reportSubscribers.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = reportSubscribers.get(key)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) reportSubscribers.delete(key)
  }
}

export async function startBotReports(): Promise<void> {
  await onBotReport(dispatchBotReport)
}
