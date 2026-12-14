import { useMemo } from "react"

import { botsStore } from "@/bots/store"
import type { PlaceSnapshot } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import {
  activeFilter,
  agentCounts,
  boardColumns,
  connectedPlaces,
  firstFailure,
  newTaskPlace,
  placeAgents,
  placeEntries,
  type PlacedScheduled,
  type PlacedTask,
} from "./board"
import { scheduledStore, useScheduledRefresh } from "./scheduled"
import { taskFilterStore, tasksStore, useTasksRefresh } from "./store"

export const scheduledOpenStore = createStore(true)

export function useTaskBoard(places: readonly PlaceSnapshot[], active: boolean) {
  const stored = taskFilterStore.use((current) => current)
  const byPlaceBots = botsStore.use((current) => current)
  const byPlaceTasks = tasksStore.use((current) => current)
  const byPlaceScheduled = scheduledStore.use((current) => current)
  const connected = useMemo(() => connectedPlaces(places), [places])
  const agents = useMemo(() => placeAgents(connected, byPlaceBots), [connected, byPlaceBots])
  const filter = useMemo(() => activeFilter(stored, agents), [stored, agents])
  const tasks: PlacedTask[] = useMemo(() => placeEntries(connected, byPlaceTasks), [connected, byPlaceTasks])
  const scheduled: PlacedScheduled[] = useMemo(() => placeEntries(connected, byPlaceScheduled), [connected, byPlaceScheduled])
  const targets = useMemo(
    () =>
      connected.map((snapshot) => ({
        place: snapshot.place,
        bots: (byPlaceBots.get(snapshot.place)?.bots ?? []).map((listed) => listed.bot.id),
      })),
    [connected, byPlaceBots],
  )
  const placeIds = useMemo(() => connected.map((snapshot) => snapshot.place), [connected])
  useTasksRefresh(placeIds, active)
  useScheduledRefresh(targets, active)
  const columns = useMemo(() => boardColumns(tasks, filter), [tasks, filter])
  const counts = useMemo(() => agentCounts(tasks), [tasks])
  return {
    filter,
    connected,
    agents,
    tasks,
    columns,
    counts,
    newPlace: newTaskPlace(connected, agents, filter.agent),
    error: firstFailure(connected, byPlaceTasks, (state) => state.error),
    actionError: firstFailure(connected, byPlaceTasks, (state) => state.actionError),
    scheduled,
    scheduledError: firstFailure(connected, byPlaceScheduled, (state) => state.error),
  }
}
