import * as v from "valibot"

import { PLACE_ID_PATTERN, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"
import { prunePinnedBots, pruneSidebarOrder } from "@/state/workspace"

import { discardBotDraftFiles, pruneBotDraftFiles } from "./drafts"
import {
  botOrganization,
  botProviders,
  checkBotProviders,
  deleteBot,
  listBots,
  setBotProviderEnabled,
  type Bot,
  type ListedBot,
  type Organization,
  type Provider,
} from "./ipc"

export const BOTS_INTERVAL_MS = 1500
export const MOBILE_BOTS_ACTIVE_INTERVAL_MS = 5_000
export const MOBILE_BOTS_IDLE_INTERVAL_MS = 15_000
export const BOT_SEEN_STORAGE_KEY = "mango.bot-seen.v1"
export const BOT_ACTIVITY_STORAGE_KEY = "mango.bot-activity.v1"
export const LAST_SHOWN_BOT_STORAGE_KEY = "mango.last-bot.v1"

export type PlaceBots = {
  bots: readonly ListedBot[]
  providers: readonly Provider[] | null
  error: string | null
  providersError: string | null
}

export type ShownBot = { place: PlaceId; bot: number }

export type ShownGroup = { place: PlaceId; group: number }

export type AggregatedBotEntry = {
  place: PlaceId
  placeLabel: string
  listed: ListedBot
}

export type BotEditor = { place: PlaceId | null; bot: Bot | null }

export type BotDeletion = { place: PlaceId; bot: Bot }

export type BotWorkerRequest = { place: PlaceId; bot: Bot }

export const botsStore = createStore<ReadonlyMap<PlaceId, PlaceBots>>(new Map())

export function replyingBots(byPlace: ReadonlyMap<PlaceId, PlaceBots>): ShownBot[] {
  return [...byPlace].flatMap(([place, state]) =>
    state.bots.filter((listed) => listed.replying).map((listed) => ({ place, bot: listed.bot.id })),
  )
}

export type BotNotice = {
  place: PlaceId
  bot: number
  outcome: "finished" | "failed"
  detail: string | null
}

const noticeListeners = new Set<(notice: BotNotice) => void>()

export function subscribeBotNotices(listener: (notice: BotNotice) => void): () => void {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

export function publishBotNotice(notice: BotNotice): void {
  for (const listener of noticeListeners) listener(notice)
}

export const botsLoadedStore = createStore<ReadonlySet<PlaceId>>(new Set())

export const botEditorStore = createStore<BotEditor | null>(null)

export const botDeletionStore = createStore<BotDeletion | null>(null)

export const botWorkerStore = createStore<BotWorkerRequest | null>(null)

const timestampMapSchema = v.record(v.string(), v.number())

const shownBotSchema = v.object({
  place: v.pipe(v.string(), v.regex(PLACE_ID_PATTERN)),
  bot: v.pipe(v.number(), v.integer(), v.minValue(0)),
})

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function readStored(key: string): unknown {
  const store = storage()
  if (store === null) return null
  try {
    const raw = store.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  } catch {
    return null
  }
}

function loadTimestamps(key: string): Readonly<Record<string, number>> {
  const checked = v.safeParse(timestampMapSchema, readStored(key))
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

export function lastShownBot(): ShownBot | null {
  const checked = v.safeParse(shownBotSchema, readStored(LAST_SHOWN_BOT_STORAGE_KEY))
  return checked.success ? checked.output : null
}

function saveLastShownBot(shown: ShownBot | null): void {
  const store = storage()
  if (store === null || shown === null) return
  try {
    store.setItem(LAST_SHOWN_BOT_STORAGE_KEY, JSON.stringify(shown))
  } catch {
    void 0
  }
}

export const shownBotStore = createStore<ShownBot | null>(null, saveLastShownBot)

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

export const shownGroupStore = createStore<ShownGroup | null>(null)

export function botKey(place: PlaceId, bot: number): string {
  return `${place}:${String(bot)}`
}

export function groupKey(place: PlaceId, group: number): string {
  return `group:${place}:${String(group)}`
}

export function getBotLastActivityMs(place: PlaceId, bot: number): number {
  return botActivityStore.get()[botKey(place, bot)] ?? 0
}

function recordActivity(key: string, activityMs: number): void {
  if (!Number.isFinite(activityMs) || activityMs <= 0) return
  const current = botActivityStore.get()
  if ((current[key] ?? 0) >= activityMs) return
  if (!(key in current) && !(key in botSeenStore.get())) markSeen(key, activityMs)
  botActivityStore.set({ ...current, [key]: activityMs })
}

function markSeen(key: string, lastActivityMs: number): void {
  if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return
  const current = botSeenStore.get()
  if ((current[key] ?? 0) >= lastActivityMs) return
  botSeenStore.set({ ...current, [key]: lastActivityMs })
}

export function recordBotActivity(place: PlaceId, bot: number, activityMs: number): void {
  recordActivity(botKey(place, bot), activityMs)
}

export function recordGroupActivity(place: PlaceId, group: number, activityMs: number): void {
  recordActivity(groupKey(place, group), activityMs)
}

export function markBotSeen(place: PlaceId, bot: number, lastActivityMs: number = getBotLastActivityMs(place, bot)): void {
  markSeen(botKey(place, bot), lastActivityMs)
}

function baselineGroups(place: PlaceId, organization: Organization): void {
  const activity = botActivityStore.get()
  const seen = botSeenStore.get()
  for (const listed of organization.groups) {
    const key = groupKey(place, listed.group.id)
    if (!(key in activity) && !(key in seen)) markSeen(key, Date.now())
  }
}

export function markGroupSeen(place: PlaceId, group: number): void {
  const key = groupKey(place, group)
  markSeen(key, botActivityStore.get()[key] ?? 0)
}

export function markBotViewed(place: PlaceId, bot: number): void {
  markBotSeen(place, bot)
}

export function isUnseen(
  key: string,
  open: boolean,
  activity: Readonly<Record<string, number>> = botActivityStore.get(),
  seen: Readonly<Record<string, number>> = botSeenStore.get(),
): boolean {
  if (open) return false
  return (activity[key] ?? 0) > (seen[key] ?? 0)
}

export function isBotUnseen(
  place: PlaceId,
  bot: number,
  open: boolean,
  activity: Readonly<Record<string, number>> = botActivityStore.get(),
  seen: Readonly<Record<string, number>> = botSeenStore.get(),
): boolean {
  return isUnseen(botKey(place, bot), open, activity, seen)
}

export function resetBotActivityAndSeen(): void {
  botActivityStore.set({})
  botSeenStore.set({})
}

export function deleteTimestampKey(store: typeof botActivityStore, key: string): void {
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

const EMPTY: PlaceBots = { bots: [], providers: null, error: null, providersError: null }

const NO_ORGANIZATION: Organization = { folders: [], groups: [] }

export const organizationStore = createStore<ReadonlyMap<PlaceId, Organization>>(new Map())

export function organizationOf(place: PlaceId, byPlace: ReadonlyMap<PlaceId, Organization> = organizationStore.get()): Organization {
  return byPlace.get(place) ?? NO_ORGANIZATION
}

function updateOrganization(place: PlaceId, change: (previous: Organization) => Organization) {
  const previous = organizationOf(place)
  const changed = change(previous)
  if (JSON.stringify(changed) === JSON.stringify(previous)) return
  organizationStore.set(new Map(organizationStore.get()).set(place, changed))
}

function update(place: PlaceId, change: (previous: PlaceBots) => PlaceBots) {
  const previous = botsStore.get().get(place) ?? EMPTY
  const changed = change(previous)
  if (JSON.stringify(changed) === JSON.stringify(previous)) return
  botsStore.set(new Map(botsStore.get()).set(place, changed))
}

const refreshes = new Map<PlaceId, number>()

export async function refreshBots(place: PlaceId) {
  const generation = (refreshes.get(place) ?? 0) + 1
  refreshes.set(place, generation)
  try {
    const [bots, organization] = await Promise.all([listBots(place), botOrganization(place)])
    if (refreshes.get(place) !== generation) return
    const previous = botsStore.get().get(place)?.bots ?? []
    for (const listed of bots) {
      const before = previous.find((candidate) => candidate.bot.id === listed.bot.id)
      if (before?.replying === true && !listed.replying) recordBotActivity(place, listed.bot.id, Date.now())
    }
    for (const listed of organization.groups) {
      const before = organizationOf(place).groups.find((candidate) => candidate.group.id === listed.group.id)
      if (before !== undefined && before.replying.length > 0 && listed.replying.length === 0) {
        recordGroupActivity(place, listed.group.id, Date.now())
      }
    }
    const liveIds = new Set(bots.map((listed) => listed.bot.id))
    prunePlaceBotTimestamps(place, liveIds)
    prunePinnedBots(place, liveIds)
    pruneSidebarOrder(place, liveIds, new Set(organization.groups.map((listed) => listed.group.id)))
    pruneBotDraftFiles(place, liveIds)
    update(place, (state) => ({ ...state, bots, error: null }))
    updateOrganization(place, () => organization)
    baselineGroups(place, organization)
    const loaded = botsLoadedStore.get()
    if (!loaded.has(place)) botsLoadedStore.set(new Set(loaded).add(place))
  } catch (failure) {
    if (refreshes.get(place) !== generation) return
    const message = String(failure)
    if (botsStore.get().get(place)?.error !== message) {
      update(place, (state) => ({ ...state, error: message }))
    }
  }
}

export function markGroupReplying(place: PlaceId, group: number, bot: number, replying: boolean): void {
  updateOrganization(place, (previous) => ({
    ...previous,
    groups: previous.groups.map((listed) =>
      listed.group.id !== group
        ? listed
        : { ...listed, replying: replying ? [...new Set([...listed.replying, bot])] : listed.replying.filter((id) => id !== bot) },
    ),
  }))
}

export function markBotReplying(place: PlaceId, bot: number, replying: boolean): void {
  update(place, (previous) => ({
    ...previous,
    bots: previous.bots.map((listed) => (listed.bot.id === bot ? { ...listed, replying } : listed)),
  }))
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
  const organization = organizationStore.get()
  if (![...organization.keys()].every((place) => places.includes(place))) {
    organizationStore.set(new Map([...organization].filter(([place]) => places.includes(place))))
  }
  const loaded = botsLoadedStore.get()
  if (![...loaded].every((place) => places.includes(place))) {
    botsLoadedStore.set(new Set([...loaded].filter((place) => places.includes(place))))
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

export function showGroup(place: PlaceId, group: number) {
  shownBotStore.set(null)
  shownGroupStore.set({ place, group })
  viewStore.set("bots")
  markGroupSeen(place, group)
}

export function showBot(place: PlaceId, bot: number) {
  shownGroupStore.set(null)
  shownBotStore.set({ place, bot })
  viewStore.set("bots")
  markBotViewed(place, bot)
}

export const botSidebarStore = createStore(false)

export const botGalleryStore = createStore(false)

export function editBot(place: PlaceId, bot: number) {
  showBot(place, bot)
  botGalleryStore.set(false)
  botSidebarStore.set(true)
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
  discardBotDraftFiles(place, bot)
  const key = botKey(place, bot)
  deleteTimestampKey(botActivityStore, key)
  deleteTimestampKey(botSeenStore, key)
  if (isShown(place, bot)) viewStore.set("terminals")
  await refreshBots(place)
}
