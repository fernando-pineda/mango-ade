import type { PlaceId } from "@/lib/ipc"
import { viewStore } from "@/state/view"
import { workspaceStore } from "@/state/workspace"

import { historyToUi, type UiHistory } from "./chunks"
import { botHistory, type ListedBot } from "./ipc"
import { isBotChatMounted } from "./queue"
import {
  botKey,
  botsStore,
  currentBotHistorySeq,
  getCachedBotHistory,
  nextBotHistorySeq,
  setCachedBotHistory,
  shownBotStore,
  subscribeAllBotReports,
  type PlaceBots,
} from "./store"

export const PRELOAD_CONCURRENCY = 2

type PreloadTask = {
  key: string
  place: PlaceId
  bot: number
  force: boolean
  priority: boolean
  resolve: (history: UiHistory | null) => void
  promise: Promise<UiHistory | null>
}

const pendingQueue: PreloadTask[] = []
const pendingByKey = new Map<string, PreloadTask>()
const inFlightByKey = new Map<string, Promise<UiHistory | null>>()
let activeWorkers = 0
let stopPreloadFn: (() => void) | null = null

function isBotCurrentlyOpen(place: PlaceId, bot: number): boolean {
  if (isBotChatMounted(place, bot)) return true
  const shown = shownBotStore.get()
  return viewStore.get() === "bots" && shown?.place === place && shown.bot === bot
}

function isValidStoredHistory(value: unknown): value is Parameters<typeof historyToUi>[0] {
  return typeof value === "object" && value !== null && Array.isArray((value as { messages?: unknown }).messages)
}

async function fetchAndCache(place: PlaceId, bot: number, force: boolean): Promise<UiHistory | null> {
  if (!force) {
    const existing = getCachedBotHistory(place, bot)
    if (existing !== null) return existing
    if (isBotCurrentlyOpen(place, bot)) return null
  }
  const seq = nextBotHistorySeq(place, bot)
  try {
    const stored = await Promise.resolve(botHistory(place, bot))
    if (!isValidStoredHistory(stored)) return null
    const ui = historyToUi(stored)
    if (seq !== currentBotHistorySeq(place, bot)) {
      return getCachedBotHistory(place, bot) ?? ui
    }
    setCachedBotHistory(place, bot, ui, seq)
    return ui
  } catch {
    return null
  }
}

function pumpQueue(): void {
  while (activeWorkers < PRELOAD_CONCURRENCY && pendingQueue.length > 0) {
    const task = pendingQueue.shift()
    if (!task) break
    pendingByKey.delete(task.key)
    activeWorkers += 1
    const run = fetchAndCache(task.place, task.bot, task.force).finally(() => {
      activeWorkers = Math.max(0, activeWorkers - 1)
      if (inFlightByKey.get(task.key) === task.promise) inFlightByKey.delete(task.key)
      pumpQueue()
    })
    run.then(task.resolve, () => {
      task.resolve(null)
    })
  }
}

export function scheduleBotPreload(
  place: PlaceId,
  bot: number,
  options: { force?: boolean; priority?: boolean } = {},
): Promise<UiHistory | null> {
  const force = options.force ?? false
  const priority = options.priority ?? false
  const key = botKey(place, bot)

  if (!force) {
    const existing = getCachedBotHistory(place, bot)
    if (existing !== null) return Promise.resolve(existing)
    if (isBotCurrentlyOpen(place, bot)) return Promise.resolve(null)
  }

  const queued = pendingByKey.get(key)
  if (queued !== undefined) {
    if (force) queued.force = true
    if (priority && !queued.priority) {
      queued.priority = true
      const idx = pendingQueue.indexOf(queued)
      if (idx > 0) {
        pendingQueue.splice(idx, 1)
        pendingQueue.unshift(queued)
      }
    }
    return queued.promise
  }

  const inFlight = inFlightByKey.get(key)
  if (inFlight !== undefined && !force) return inFlight

  let resolveTask: (history: UiHistory | null) => void = () => {}
  const promise = new Promise<UiHistory | null>((resolve) => {
    resolveTask = resolve
  })

  if (inFlight !== undefined && force) {
    const chained: Promise<UiHistory | null> = inFlight
      .then(() => fetchAndCache(place, bot, true))
      .finally(() => {
        if (inFlightByKey.get(key) === chained) inFlightByKey.delete(key)
      })
    inFlightByKey.set(key, chained)
    return chained
  }

  const task: PreloadTask = {
    key,
    place,
    bot,
    force,
    priority,
    resolve: resolveTask,
    promise,
  }
  pendingByKey.set(key, task)
  inFlightByKey.set(key, promise)
  if (priority) pendingQueue.unshift(task)
  else pendingQueue.push(task)
  pumpQueue()
  return promise
}

export function preloadPlaceBots(place: PlaceId, bots: readonly ListedBot[]): void {
  const pinned = new Set(workspaceStore.get().pinnedBots)
  const prioritized = [...bots].toSorted((a, b) => {
    const aScore = (a.replying ? 2 : 0) + (pinned.has(botKey(place, a.bot.id)) ? 1 : 0)
    const bScore = (b.replying ? 2 : 0) + (pinned.has(botKey(place, b.bot.id)) ? 1 : 0)
    return bScore - aScore
  })
  for (const listed of prioritized) {
    if (getCachedBotHistory(place, listed.bot.id) !== null) continue
    if (isBotCurrentlyOpen(place, listed.bot.id)) continue
    void scheduleBotPreload(place, listed.bot.id, { priority: listed.replying || pinned.has(botKey(place, listed.bot.id)) })
  }
}

export function cancelBotPreload(place: PlaceId, bot: number): void {
  const key = botKey(place, bot)
  const task = pendingByKey.get(key)
  if (task === undefined) return
  pendingByKey.delete(key)
  const index = pendingQueue.indexOf(task)
  if (index >= 0) pendingQueue.splice(index, 1)
  inFlightByKey.delete(key)
  task.resolve(null)
}

export function pruneBotPreloads(byPlace: ReadonlyMap<PlaceId, PlaceBots>): void {
  const liveKeys = new Set<string>()
  for (const [place, state] of byPlace) {
    for (const listed of state.bots) liveKeys.add(botKey(place, listed.bot.id))
  }
  for (let i = pendingQueue.length - 1; i >= 0; i -= 1) {
    const task = pendingQueue[i]
    if (!task || liveKeys.has(task.key)) continue
    pendingQueue.splice(i, 1)
    pendingByKey.delete(task.key)
    inFlightByKey.delete(task.key)
    task.resolve(null)
  }
}

export function resetBotPreloadQueue(): void {
  while (pendingQueue.length > 0) {
    const task = pendingQueue.shift()
    if (task) task.resolve(null)
  }
  pendingByKey.clear()
  inFlightByKey.clear()
  activeWorkers = 0
}

export function startBotHistoryPreload(): () => void {
  if (stopPreloadFn !== null) return stopPreloadFn
  let previousReplying = new Map<string, boolean>()

  const syncFromStore = (byPlace: ReadonlyMap<PlaceId, PlaceBots>) => {
    pruneBotPreloads(byPlace)
    const nextReplying = new Map<string, boolean>()
    for (const [place, state] of byPlace) {
      for (const listed of state.bots) {
        const key = botKey(place, listed.bot.id)
        nextReplying.set(key, listed.replying)
        if (previousReplying.get(key) === true && !listed.replying && !isBotCurrentlyOpen(place, listed.bot.id)) {
          void scheduleBotPreload(place, listed.bot.id, { force: true, priority: true })
        }
      }
      preloadPlaceBots(place, state.bots)
    }
    previousReplying = nextReplying
  }

  syncFromStore(botsStore.get())
  const unsubBots = botsStore.subscribe(() => {
    syncFromStore(botsStore.get())
  })
  const unsubReports = subscribeAllBotReports((report) => {
    if (isBotCurrentlyOpen(report.place, report.bot)) return
    const force = report.message.kind !== "compaction"
    void scheduleBotPreload(report.place, report.bot, { force, priority: true })
  })

  const stop = () => {
    unsubBots()
    unsubReports()
    if (stopPreloadFn === stop) stopPreloadFn = null
  }
  stopPreloadFn = stop
  return stop
}
