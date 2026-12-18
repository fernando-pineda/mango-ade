import { useEffect } from "react"

import { botTasks, type ScheduledTask } from "@/bots/scheduled-tasks"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import type { AgentFilter } from "./placed"

export const SCHEDULED_INTERVAL_MS = 15_000

export type PlaceScheduled = { tasks: readonly ScheduledTask[]; error: string | null; loaded: boolean }

const EMPTY: PlaceScheduled = { tasks: [], error: null, loaded: false }

export const scheduledStore = createStore<ReadonlyMap<PlaceId, PlaceScheduled>>(new Map())

export const scheduledFilterStore = createStore<AgentFilter>("all")

const generations = new Map<PlaceId, number>()

export function placeScheduled(place: PlaceId | null): PlaceScheduled {
  return place === null ? EMPTY : (scheduledStore.get().get(place) ?? EMPTY)
}

function update(place: PlaceId, change: (previous: PlaceScheduled) => PlaceScheduled) {
  scheduledStore.set(new Map(scheduledStore.get()).set(place, change(placeScheduled(place))))
}

function bump(place: PlaceId): number {
  const next = (generations.get(place) ?? 0) + 1
  generations.set(place, next)
  return next
}

export async function refreshScheduled(place: PlaceId, bots: readonly number[]): Promise<void> {
  const generation = bump(place)
  const results = await Promise.allSettled(bots.map((bot) => botTasks(place, bot)))
  if (generations.get(place) !== generation) return
  update(place, (previous) => {
    const tasks = results.flatMap((result, index) =>
      result.status === "fulfilled" ? result.value : previous.tasks.filter((task) => task.botId === bots[index]),
    )
    const failure = results.find((result) => result.status === "rejected")
    return { tasks, error: failure === undefined ? null : String(failure.reason), loaded: true }
  })
}

export function replaceScheduled(place: PlaceId, task: ScheduledTask) {
  bump(place)
  update(place, (previous) => ({
    ...previous,
    tasks: previous.tasks.some((existing) => existing.id === task.id)
      ? previous.tasks.map((existing) => (existing.id === task.id ? task : existing))
      : [...previous.tasks, task],
  }))
}

export function dropScheduled(place: PlaceId, task: number) {
  bump(place)
  update(place, (previous) => ({ ...previous, tasks: previous.tasks.filter((existing) => existing.id !== task) }))
}

export type ScheduledTarget = { place: PlaceId; bots: readonly number[] }

export function useScheduledRefresh(targets: readonly ScheduledTarget[], active: boolean) {
  const targetsKey = JSON.stringify(targets)
  useEffect(() => {
    if (!active) return
    const refresh = () => {
      for (const { place, bots } of JSON.parse(targetsKey) as ScheduledTarget[]) void refreshScheduled(place, bots)
    }
    refresh()
    const timer = setInterval(refresh, SCHEDULED_INTERVAL_MS)
    return () => {
      clearInterval(timer)
    }
  }, [targetsKey, active])
}
