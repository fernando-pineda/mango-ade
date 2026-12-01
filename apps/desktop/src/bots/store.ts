import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"

import { clearBotDraft } from "./drafts"
import { botProviders, checkBotProviders, clearBot, deleteBot, listBots, setBotProviderEnabled, type Bot, type ListedBot, type Provider } from "./ipc"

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

export const chatRevisionStore = createStore(0)

const EMPTY: PlaceBots = { bots: [], providers: null, error: null, providersError: null }

function update(place: PlaceId, change: (previous: PlaceBots) => PlaceBots) {
  const previous = botsStore.get().get(place) ?? EMPTY
  const changed = change(previous)
  if (JSON.stringify(changed) === JSON.stringify(previous)) return
  botsStore.set(new Map(botsStore.get()).set(place, changed))
}

export async function refreshBots(place: PlaceId) {
  try {
    const bots = await listBots(place)
    update(place, (previous) => ({ ...previous, bots, error: null }))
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
  if ([...current.keys()].every((place) => places.includes(place))) return
  botsStore.set(new Map([...current].filter(([place]) => places.includes(place))))
}

function isShown(place: PlaceId, bot: number): boolean {
  const shown = shownBotStore.get()
  return viewStore.get() === "bots" && shown?.place === place && shown.bot === bot
}

export function showBot(place: PlaceId, bot: number) {
  shownBotStore.set({ place, bot })
  viewStore.set("bots")
}

export async function clearChat(place: PlaceId, bot: number) {
  await clearBot(place, bot)
  clearBotDraft(place, bot)
  chatRevisionStore.set(chatRevisionStore.get() + 1)
}

export async function removeBot(place: PlaceId, bot: number) {
  await deleteBot(place, bot)
  clearBotDraft(place, bot)
  if (isShown(place, bot)) viewStore.set("terminals")
  await refreshBots(place)
}
