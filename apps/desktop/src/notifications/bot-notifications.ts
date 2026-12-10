import { DEFAULT_AVATAR } from "@/bots/avatar-model"
import type { Bot } from "@/bots/ipc"
import { takeSilentTurn } from "@/bots/chat-store"
import { botKey, botsStore, replyingBots, showBot, shownBotStore, type PlaceBots, type ShownBot } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { notificationsEnabledStore } from "./notification-setting"

export type BotNotificationKind = "done"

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
const NOTIFICATION_TITLE = "Mango needs you"

const HEADLINES: Record<BotNotificationKind, string> = { done: "Finished" }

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

function formatOsBody(kind: BotNotificationKind, botName: string, placeLabel: string, detail: string | null): string {
  const summary = `${botName} is ${kind} · ${placeLabel}`
  return detail === null ? summary : `${summary}\n${detail}`
}

function replyingByKey(byPlace: ReadonlyMap<PlaceId, PlaceBots>): Map<string, ShownBot> {
  return new Map(replyingBots(byPlace).map((target) => [botKey(target.place, target.bot), target]))
}

function isListed(byPlace: ReadonlyMap<PlaceId, PlaceBots>, target: ShownBot): boolean {
  return byPlace.get(target.place)?.bots.some((entry) => entry.bot.id === target.bot) ?? false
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
  let previous = replyingByKey(botsStore.get())

  const emitNotification = (place: PlaceId, bot: number, kind: BotNotificationKind, detail: string | null) => {
    if (!active || !notificationsEnabledStore.get() || isBotFocused(place, bot, isWindowFocused())) return
    const info = resolveBotInfo(place, bot)
    pushBotToast({
      place,
      placeLabel: info.placeLabel,
      bot,
      botName: info.botName,
      avatar: info.avatar,
      kind,
      headline: HEADLINES[kind],
      detail,
    })
    if (canSendOsNotification()) {
      sendOsNotification({
        place,
        bot,
        title: NOTIFICATION_TITLE,
        body: formatOsBody(kind, info.botName, info.placeLabel, detail),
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
    const next = replyingByKey(byPlace)
    for (const [key, target] of previous) {
      if (next.has(key) || !isListed(byPlace, target)) continue
      if (takeSilentTurn(target.place, target.bot)) continue
      emitNotification(target.place, target.bot, "done", null)
    }
    previous = next
  })
  const unsubShown = shownBotStore.subscribe(dismissIfFocused)
  const unsubView = viewStore.subscribe(dismissIfFocused)
  const unsubFocus = onFocusChangeSubscribe?.((focused) => {
    if (focused) dismissIfFocused()
  })

  return () => {
    active = false
    unsubBots()
    unsubShown()
    unsubView()
    unsubFocus?.()
    clearBotToasts()
  }
}
