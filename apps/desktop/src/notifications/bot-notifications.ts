import type { BotUIMessage, UiHistory } from "@/bots/chunks"
import { scheduleBotPreload } from "@/bots/history-cache"
import type { Bot, BotReportEvent, StoredMessage } from "@/bots/ipc"
import {
  botKey,
  botsStore,
  showBot,
  shownBotStore,
  subscribeAllBotReports,
  subscribeBotFailures,
  type PlaceBots,
} from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { notificationsEnabledStore } from "./notification-setting"

export type BotNotificationKind = "finished" | "report" | "failed"

export type BotToastItem = {
  id: string
  place: PlaceId
  placeLabel: string
  bot: number
  botName: string
  avatar: Bot["spec"]["avatar"]
  kind: BotNotificationKind
  headline: string
  detail: string | null
  createdAtMs: number
}

export type BotOsNotification = {
  place: PlaceId
  bot: number
  title: string
  body: string
}

export type BotNotificationStartOptions = {
  isWindowFocused: () => boolean
  canSendOsNotification: () => boolean
  sendOsNotification: (notification: BotOsNotification) => void
  onFocusChangeSubscribe?: (listener: (focused: boolean) => void) => () => void
  toastTtlMs?: number
}

const MAX_TOASTS = 3
const DEFAULT_TOAST_TTL_MS = 7000
const MAX_SEEN_REPORTS = 200
const RECENT_FAILURE_WINDOW_MS = 5000
const DEFAULT_AVATAR: Bot["spec"]["avatar"] = { shape: "circle", color: "#ff6a1a" }
const NOTIFICATION_TITLE = "Mango needs you"

export const botToastsStore = createStore<readonly BotToastItem[]>([])

let toastSeq = 0
let activeTtlMs = DEFAULT_TOAST_TTL_MS
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

function clearToastTimer(id: string): void {
  const timer = toastTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    toastTimers.delete(id)
  }
}

function scheduleToastTimer(id: string): void {
  clearToastTimer(id)
  if (activeTtlMs <= 0) return
  toastTimers.set(
    id,
    setTimeout(() => {
      dismissBotToast(id)
    }, activeTtlMs),
  )
}

export function pauseBotToastTimer(id: string): void {
  clearToastTimer(id)
}

export function resumeBotToastTimer(id: string): void {
  if (!botToastsStore.get().some((item) => item.id === id)) return
  scheduleToastTimer(id)
}

export function dismissBotToast(id: string): void {
  clearToastTimer(id)
  const current = botToastsStore.get()
  if (!current.some((item) => item.id === id)) return
  botToastsStore.set(current.filter((item) => item.id !== id))
}

export function dismissBotToastsForBot(place: PlaceId, bot: number): void {
  const current = botToastsStore.get()
  const matching = current.filter((item) => item.place === place && item.bot === bot)
  if (matching.length === 0) return
  for (const item of matching) clearToastTimer(item.id)
  botToastsStore.set(current.filter((item) => item.place !== place || item.bot !== bot))
}

export function clearBotToasts(): void {
  for (const id of toastTimers.keys()) clearToastTimer(id)
  if (botToastsStore.get().length > 0) botToastsStore.set([])
}

function pushBotToast(item: Omit<BotToastItem, "id" | "createdAtMs">): void {
  toastSeq += 1
  const created: BotToastItem = {
    ...item,
    id: `bot-toast-${String(toastSeq)}`,
    createdAtMs: Date.now(),
  }
  const withoutDuplicateBot = botToastsStore
    .get()
    .filter((existing) => existing.place !== item.place || existing.bot !== item.bot)
  const next = [created, ...withoutDuplicateBot]
  for (const dropped of next.slice(MAX_TOASTS)) clearToastTimer(dropped.id)
  botToastsStore.set(next.slice(0, MAX_TOASTS))
  scheduleToastTimer(created.id)
}

function truncateText(raw: string, maxLength: number): string {
  const collapsed = raw.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxLength) return collapsed
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`
}

function uiMessageSnippet(message: BotUIMessage): string | null {
  const joined = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join(" ")
  const trimmed = joined.replace(/\s+/g, " ").trim()
  return trimmed === "" ? null : truncateText(trimmed, 140)
}

function storedMessageSnippet(message: StoredMessage): string | null {
  const joined = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join(" ")
  const trimmed = joined.replace(/\s+/g, " ").trim()
  return trimmed === "" ? null : truncateText(trimmed, 140)
}

export function classifyBotTurnOutcome(history: UiHistory | null): {
  kind: "finished" | "failed"
  detail: string | null
} {
  const last = history?.messages.at(-1)
  if (last === undefined || last.role !== "assistant") {
    return { kind: "finished", detail: null }
  }
  const lastPart = last.parts.at(-1)
  if (lastPart?.type === "text") {
    const trimmed = lastPart.text.trimEnd()
    const match = /(?:^|\n\n)\[([^\]\n][^\]]*)\]$/.exec(trimmed)
    if (match?.[1]) {
      const errorText = match[1].trim()
      if (errorText !== "" && errorText.toLowerCase() !== "stopped by the owner") {
        return { kind: "failed", detail: truncateText(errorText, 160) }
      }
    }
  }
  if (lastPart?.type === "dynamic-tool" && lastPart.state === "output-error") {
    const errorText = lastPart.errorText.trim()
    if (errorText !== "" && errorText.toLowerCase() !== "stopped by the owner") {
      return { kind: "failed", detail: truncateText(errorText, 160) }
    }
  }
  return { kind: "finished", detail: uiMessageSnippet(last) }
}

export function isBotFocused(place: PlaceId, bot: number, windowFocused: boolean): boolean {
  if (!windowFocused || viewStore.get() !== "bots") return false
  const shown = shownBotStore.get()
  return shown !== null && shown.place === place && shown.bot === bot
}

export function openBotFromNotification(place: PlaceId, bot: number): void {
  dismissBotToastsForBot(place, bot)
  showBot(place, bot)
}

function resolveBotInfo(place: PlaceId, botId: number): {
  botName: string
  avatar: Bot["spec"]["avatar"]
  placeLabel: string
} {
  const bot = botsStore
    .get()
    .get(place)
    ?.bots.find((entry) => entry.bot.id === botId)?.bot
  const placeLabel =
    placesStore.get().places.find((entry) => entry.place === place)?.label.trim() || place
  return {
    botName: bot?.spec.name.trim() || `Bot #${String(botId)}`,
    avatar: bot?.spec.avatar ?? DEFAULT_AVATAR,
    placeLabel,
  }
}

function formatOsBody(
  kind: BotNotificationKind,
  botName: string,
  placeLabel: string,
  headline: string,
  detail: string | null,
): string {
  const summary =
    kind === "finished"
      ? `${botName} finished · ${placeLabel}`
      : kind === "failed"
        ? `${botName} failed · ${placeLabel}`
        : `${botName} (${placeLabel}) · ${headline}`
  return detail === null ? summary : `${summary}\n${detail}`
}

function isAgentReport(report: BotReportEvent): boolean {
  if (report.message.kind === "compaction") return false
  return report.message.kind === "agent-report" || report.message.agent !== undefined
}

function reportDedupKey(report: BotReportEvent): string {
  const text = report.message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
  return `${report.place}:${String(report.bot)}:${String(report.message.sentAtMs)}:${String(report.message.agent?.session ?? "")}:${text}`
}

function pruneDeletedBotToasts(byPlace: ReadonlyMap<PlaceId, PlaceBots>): void {
  const current = botToastsStore.get()
  if (current.length === 0) return
  const kept = current.filter((item) => {
    const placeState = byPlace.get(item.place)
    if (placeState === undefined) return false
    return placeState.bots.some((entry) => entry.bot.id === item.bot)
  })
  if (kept.length === current.length) return
  const keptIds = new Set(kept.map((item) => item.id))
  for (const item of current) {
    if (!keptIds.has(item.id)) clearToastTimer(item.id)
  }
  botToastsStore.set(kept)
}

export function startBotNotifications({
  isWindowFocused,
  canSendOsNotification,
  sendOsNotification,
  onFocusChangeSubscribe,
  toastTtlMs = DEFAULT_TOAST_TTL_MS,
}: BotNotificationStartOptions): () => void {
  activeTtlMs = toastTtlMs
  let active = true
  let previousReplying = new Map<string, boolean>()
  const recentFailureAt = new Map<string, number>()
  const seenReports = new Set<string>()

  const snapshotReplying = (byPlace: ReadonlyMap<PlaceId, PlaceBots>) => {
    const next = new Map<string, boolean>()
    for (const [place, state] of byPlace) {
      for (const entry of state.bots) {
        next.set(botKey(place, entry.bot.id), entry.replying)
      }
    }
    return next
  }

  previousReplying = snapshotReplying(botsStore.get())

  const emitNotification = (
    place: PlaceId,
    bot: number,
    kind: BotNotificationKind,
    headline: string,
    detail: string | null,
  ) => {
    if (!active || !notificationsEnabledStore.get() || isBotFocused(place, bot, isWindowFocused())) return
    const info = resolveBotInfo(place, bot)
    pushBotToast({
      place,
      placeLabel: info.placeLabel,
      bot,
      botName: info.botName,
      avatar: info.avatar,
      kind,
      headline,
      detail,
    })
    if (canSendOsNotification()) {
      sendOsNotification({
        place,
        bot,
        title: NOTIFICATION_TITLE,
        body: formatOsBody(kind, info.botName, info.placeLabel, headline, detail),
      })
    }
  }

  const dismissIfFocused = () => {
    if (!isWindowFocused() || viewStore.get() !== "bots") return
    const shown = shownBotStore.get()
    if (shown !== null) dismissBotToastsForBot(shown.place, shown.bot)
  }

  const unsubBots = botsStore.subscribe(() => {
    const byPlace = botsStore.get()
    pruneDeletedBotToasts(byPlace)
    const nextReplying = snapshotReplying(byPlace)
    for (const [place, state] of byPlace) {
      for (const entry of state.bots) {
        const key = botKey(place, entry.bot.id)
        const wasReplying = previousReplying.get(key)
        if (entry.replying) {
          recentFailureAt.delete(key)
          continue
        }
        if (wasReplying === true && !isBotFocused(place, entry.bot.id, isWindowFocused()) && notificationsEnabledStore.get()) {
          void scheduleBotPreload(place, entry.bot.id, { force: true, priority: true }).then((history) => {
            if (!active || isBotFocused(place, entry.bot.id, isWindowFocused()) || !notificationsEnabledStore.get()) return
            const failedAt = recentFailureAt.get(key)
            if (failedAt !== undefined && Date.now() - failedAt < RECENT_FAILURE_WINDOW_MS) return
            const outcome = classifyBotTurnOutcome(history)
            if (outcome.kind === "failed") {
              recentFailureAt.set(key, Date.now())
              emitNotification(place, entry.bot.id, "failed", "Turn failed", outcome.detail)
              return
            }
            emitNotification(place, entry.bot.id, "finished", "Finished replying", outcome.detail)
          })
        }
      }
    }
    previousReplying = nextReplying
  })

  const unsubReports = subscribeAllBotReports((report) => {
    if (!isAgentReport(report)) return
    const dedup = reportDedupKey(report)
    if (seenReports.has(dedup)) return
    seenReports.add(dedup)
    if (seenReports.size > MAX_SEEN_REPORTS) {
      const oldest = seenReports.keys().next().value
      if (oldest !== undefined) seenReports.delete(oldest)
    }
    const agent = report.message.agent
    const agentName = agent?.name.trim() || (agent ? `Agent #${String(agent.session)}` : "Agent")
    emitNotification(
      report.place,
      report.bot,
      "report",
      `${agentName} sent a report`,
      storedMessageSnippet(report.message),
    )
  })

  const unsubFailures = subscribeBotFailures((failure) => {
    const key = botKey(failure.place, failure.bot)
    recentFailureAt.set(key, Date.now())
    emitNotification(failure.place, failure.bot, "failed", "Turn failed", truncateText(failure.message, 160))
  })

  const unsubShown = shownBotStore.subscribe(dismissIfFocused)
  const unsubView = viewStore.subscribe(dismissIfFocused)
  const unsubFocus = onFocusChangeSubscribe?.((focused) => {
    if (focused) dismissIfFocused()
  })

  return () => {
    active = false
    unsubBots()
    unsubReports()
    unsubFailures()
    unsubShown()
    unsubView()
    unsubFocus?.()
    clearBotToasts()
  }
}