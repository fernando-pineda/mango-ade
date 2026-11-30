import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"

import { botProviders, clearBot, deleteBot, listBots, type Bot, type ListedBot, type Provider } from "./ipc"

export const BOTS_INTERVAL_MS = 1500

export type PlaceBots = { bots: readonly ListedBot[]; providers: readonly Provider[] | null; error: string | null }

export type ShownBot = { place: PlaceId; bot: number }

export type BotEditor = { place: PlaceId | null; bot: Bot | null }

export type BotDeletion = { place: PlaceId; bot: Bot }

export const botsStore = createStore<ReadonlyMap<PlaceId, PlaceBots>>(new Map())

export const shownBotStore = createStore<ShownBot | null>(null)

export const botEditorStore = createStore<BotEditor | null>(null)

export const botDeletionStore = createStore<BotDeletion | null>(null)

export const chatRevisionStore = createStore(0)

function update(place: PlaceId, change: (previous: PlaceBots) => PlaceBots) {
  const next = new Map(botsStore.get())
  next.set(place, change(next.get(place) ?? { bots: [], providers: null, error: null }))
  botsStore.set(next)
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
    update(place, (previous) => ({ ...previous, providers }))
  } catch (failure) {
    update(place, (previous) => ({ ...previous, error: String(failure) }))
  }
}

export function keepPlaces(places: readonly PlaceId[]) {
  const current = botsStore.get()
  if ([...current.keys()].every((place) => places.includes(place))) return
  botsStore.set(new Map([...current].filter(([place]) => places.includes(place))))
}

export function isShown(place: PlaceId, bot: number): boolean {
  const shown = shownBotStore.get()
  return viewStore.get() === "bots" && shown?.place === place && shown.bot === bot
}

export function showBot(place: PlaceId, bot: number) {
  shownBotStore.set({ place, bot })
  viewStore.set("bots")
}

export async function clearChat(place: PlaceId, bot: number) {
  await clearBot(place, bot)
  chatRevisionStore.set(chatRevisionStore.get() + 1)
}

export async function removeBot(place: PlaceId, bot: number) {
  await deleteBot(place, bot)
  if (isShown(place, bot)) viewStore.set("terminals")
  await refreshBots(place)
}
