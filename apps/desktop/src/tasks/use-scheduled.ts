import { useMemo } from "react"

import { botsStore } from "@/bots/store"
import type { PlaceSnapshot } from "@/lib/ipc"

import { activeFilter, connectedPlaces, filterScheduled, firstFailure, placeAgents, placeEntries, scheduledCounts, type PlacedScheduled } from "./placed"
import { scheduledFilterStore, scheduledStore, useScheduledRefresh } from "./scheduled"

export function useScheduled(places: readonly PlaceSnapshot[], active: boolean) {
  const stored = scheduledFilterStore.use((current) => current)
  const byPlaceBots = botsStore.use((current) => current)
  const byPlaceScheduled = scheduledStore.use((current) => current)
  const connected = useMemo(() => connectedPlaces(places), [places])
  const agents = useMemo(() => placeAgents(connected, byPlaceBots), [connected, byPlaceBots])
  const filter = useMemo(() => activeFilter(stored, agents), [stored, agents])
  const all: PlacedScheduled[] = useMemo(() => placeEntries(connected, byPlaceScheduled), [connected, byPlaceScheduled])
  const targets = useMemo(
    () =>
      connected.map((snapshot) => ({
        place: snapshot.place,
        bots: (byPlaceBots.get(snapshot.place)?.bots ?? []).map((listed) => listed.bot.id),
      })),
    [connected, byPlaceBots],
  )
  useScheduledRefresh(targets, active)
  const tasks = useMemo(() => filterScheduled(all, filter), [all, filter])
  const counts = useMemo(() => scheduledCounts(all), [all])
  return {
    connected,
    agents,
    filter,
    tasks,
    total: all.length,
    counts,
    error: firstFailure(connected, byPlaceScheduled, (state) => state.error),
  }
}
