import type { AvatarState } from "open-bot-avatar"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"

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
  toBotImageInputs,
  type BotQueueItem,
} from "./queue"

export const BOTS_INTERVAL_MS = 1500

export type PlaceBots = {
  bots: readonly ListedBot[]
  providers: readonly Provider[] | null
  error: string | null
  providersError: string | null
}

export type ShownBot = { place: PlaceId; bot: number }

export type BotEditor = { place: PlaceId | null; bot: Bot | null }

export type BotDeletion = { place: PlaceId; bot: Bot }

export const botsStore = createStore<ReadonlyMap<PlaceId, PlaceBots>>(new Map())

export const shownBotStore = createStore<ShownBot | null>(null)

export const botEditorStore = createStore<BotEditor | null>(null)

export const botDeletionStore = createStore<BotDeletion | null>(null)

export const chatRevisionStore = createStore<number>(0)

export const botAvatarStateStore = createStore<ReadonlyMap<string, AvatarState>>(new Map())

export const botHistoryStore = createStore<ReadonlyMap<string, UiHistory>>(new Map())

const historySeqs = new Map<string, number>()

export function botKey(place: PlaceId, bot: number): string {
  return `${place}:${String(bot)}`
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
  if (current.get(key) === state) return
  botAvatarStateStore.set(new Map(current).set(key, state))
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

function queuedItemToStoredMessage(item: BotQueueItem): StoredMessage {
  const parts: StoredMessage["parts"] = item.files.map((file) => {
    const marker = ";base64,"
    const index = file.url.indexOf(marker)
    return {
      type: "image",
      mimeType: file.mediaType,
      ...(file.filename !== undefined ? { name: file.filename } : {}),
      data: index >= 0 ? file.url.slice(index + marker.length) : file.url,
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
  if (!claimBotDispatch(place, bot)) return
  try {
    const latest = await botHistory(place, bot)
    setCachedBotHistory(place, bot, historyToUi(latest))
    if (latest.replying !== null || isBotChatMounted(place, bot)) return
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
      await sendToBot(place, bot, next.text, toBotImageInputs(next.files), (chunk) => {
        streamState.sawChunk = true
        if (chunk.type === "failed") streamState.chunkFailed = true
      })
      if (streamState.chunkFailed) pauseBotQueue(place, bot)
    } catch {
      if (!streamState.sawChunk) requeueFrontBotMessage(place, bot, next)
      pauseBotQueue(place, bot)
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
    void refreshBots(place)
  }
}

export function processBackgroundBotQueues(place: PlaceId): void {
  const bots = botsStore.get().get(place)?.bots ?? []
  for (const listed of bots) {
    if (listed.replying) continue
    if (isBotChatMounted(place, listed.bot.id)) continue
    const queue = getBotQueue(place, listed.bot.id)
    if (queue.paused || queue.items.length === 0) continue
    void dispatchQueuedInBackground(place, listed.bot.id)
  }
}

export async function refreshBots(place: PlaceId) {
  try {
    const bots = await listBots(place)
    update(place, (previous) => ({ ...previous, bots, error: null }))
    processBackgroundBotQueues(place)
  } catch (failure) {
    update(place, (previous) => ({ ...previous, error: String(failure) }))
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

export function showBot(place: PlaceId, bot: number) {
  shownBotStore.set({ place, bot })
  viewStore.set("bots")
}


export async function removeBot(place: PlaceId, bot: number) {
  await deleteBot(place, bot)
  clearBotDraft(place, bot)
  clearBotQueue(place, bot)
  deleteBotHistory(place, bot)
  setLiveBotAvatarState(place, bot, null)
  if (isShown(place, bot)) viewStore.set("terminals")
  await refreshBots(place)
}

type ReportSubscriber = (message: StoredMessage) => void

const reportSubscribers = new Map<string, Set<ReportSubscriber>>()

export function dispatchBotReport(report: BotReportEvent) {
  appendCachedBotReport(report.place, report.bot, report.message)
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
