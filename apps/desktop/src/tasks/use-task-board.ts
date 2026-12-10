import { useMemo } from "react"

import { botsStore } from "@/bots/store"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { createStore } from "@/lib/store"

import { agentCounts, boardColumns } from "./board"
import { scheduledStore, useScheduledRefresh } from "./scheduled"
import { taskFilterStore, tasksStore, useTasksRefresh } from "./store"

export const scheduledOpenStore = createStore(true)

export function boardPlace(places: readonly PlaceSnapshot[], wanted: PlaceId | null): PlaceSnapshot | null {
  const connected = places.filter(isConnected)
  return connected.find((snapshot) => snapshot.place === wanted) ?? connected[0] ?? null
}

export function useTaskBoard(places: readonly PlaceSnapshot[], active: boolean) {
  const filter = taskFilterStore.use((current) => current)
  const snapshot = boardPlace(places, filter.place)
  const place = snapshot?.place ?? null
  const bots = botsStore.use((current) => (place === null ? undefined : current.get(place)?.bots))
  const loaded = tasksStore.use((current) => (place === null ? undefined : current.get(place)))
  const scheduled = scheduledStore.use((current) => (place === null ? undefined : current.get(place)))
  const agents = useMemo(() => bots ?? [], [bots])
  const tasks = useMemo(() => loaded?.tasks ?? [], [loaded])
  const botIds = useMemo(() => agents.map((listed) => listed.bot.id), [agents])
  useTasksRefresh(place, active)
  useScheduledRefresh(place, botIds, active)
  const columns = useMemo(() => boardColumns(tasks, filter), [tasks, filter])
  const counts = useMemo(() => agentCounts(tasks), [tasks])
  return {
    filter,
    snapshot,
    place,
    bots: agents,
    tasks,
    columns,
    counts,
    error: loaded?.error ?? null,
    actionError: loaded?.actionError ?? null,
    loaded: loaded?.loaded ?? false,
    scheduled: scheduled?.tasks ?? [],
    scheduledError: scheduled?.error ?? null,
  }
}
