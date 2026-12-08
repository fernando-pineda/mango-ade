import { useEffect, useState } from "react"

import {
  botsLoadedStore,
  botsStore,
  lastShownBot,
  showBot,
  shownBotStore,
  type PlaceBots,
  type ShownBot,
} from "@/bots/store"
import type { PlaceId, PlaceSnapshot, Settings } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"

import { needsHostSetup, remotePlaces } from "./mobile-places"

type Restore = { saved: ShownBot | null }

const restoreStore = createStore<Restore | null>(null)

function answered(snapshot: PlaceSnapshot, loaded: ReadonlySet<PlaceId>): boolean {
  const { kind } = snapshot.status
  return loaded.has(snapshot.place) || kind === "mismatch" || kind === "unsupported" || kind === "invalid"
}

export function resolveStartupBot(
  remotes: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, PlaceBots>,
  loaded: ReadonlySet<PlaceId>,
  saved: ShownBot | null,
): ShownBot | null | undefined {
  if (remotes.length === 0) return undefined
  const botsOf = (snapshot: PlaceSnapshot) =>
    answered(snapshot, loaded) ? (loaded.has(snapshot.place) ? (byPlace.get(snapshot.place)?.bots ?? []) : []) : null
  const savedPlace = saved === null ? undefined : remotes.find((snapshot) => snapshot.place === saved.place)
  if (saved !== null && savedPlace !== undefined) {
    const bots = botsOf(savedPlace)
    if (bots === null) return undefined
    if (bots.some((listed) => listed.bot.id === saved.bot)) return saved
  }
  for (const snapshot of remotes) {
    const first = botsOf(snapshot)?.[0]
    if (first !== undefined) return { place: snapshot.place, bot: first.bot.id }
  }
  return remotes.every((snapshot) => answered(snapshot, loaded)) ? null : undefined
}

export function beginStartupRestore(): void {
  const saved = lastShownBot()
  restoreStore.set({ saved })
  shownBotStore.set(saved)
  viewStore.set("bots")
}

function sameBot(a: ShownBot | null, b: ShownBot | null): boolean {
  return a === b || (a !== null && b !== null && a.place === b.place && a.bot === b.bot)
}

export function settleStartupRestore(places: readonly PlaceSnapshot[], settings: Settings | null): void {
  const restore = restoreStore.get()
  if (restore === null) return
  if (needsHostSetup(places, settings)) {
    restoreStore.set(null)
    if (viewStore.get() === "bots") viewStore.set("terminals")
    return
  }
  const target = resolveStartupBot(remotePlaces(places), botsStore.get(), botsLoadedStore.get(), restore.saved)
  if (target === undefined) return
  restoreStore.set(null)
  if (viewStore.get() !== "bots" || !sameBot(shownBotStore.get(), restore.saved)) return
  if (target === null) viewStore.set("terminals")
  else showBot(target.place, target.bot)
}

export function useStartupBotRestore(places: readonly PlaceSnapshot[], settings: Settings | null): boolean {
  useState(beginStartupRestore)
  const byPlace = botsStore.use((current) => current)
  const loaded = botsLoadedStore.use((current) => current)
  useEffect(() => {
    settleStartupRestore(places, settings)
  }, [places, settings, byPlace, loaded])
  return restoreStore.use((restore) => restore !== null)
}
