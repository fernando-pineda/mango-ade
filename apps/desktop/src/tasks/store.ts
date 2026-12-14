import { useEffect } from "react"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { applyMove, type AgentFilter } from "./board"
import {
  createWorkTask,
  deleteWorkTask,
  listWorkTasks,
  moveWorkTask,
  updateWorkTask,
  type WorkTask,
  type WorkTaskPatch,
  type WorkTaskSpec,
  type WorkTaskStatus,
} from "./ipc"

export const TASKS_INTERVAL_MS = 3000

export type PlaceTasks = { tasks: readonly WorkTask[]; error: string | null; actionError: string | null; loaded: boolean }

export type TaskEditor = { place: PlaceId; task: WorkTask | null; status: WorkTaskStatus }

export type TaskBoardFilter = { agent: AgentFilter; query: string }

const EMPTY: PlaceTasks = { tasks: [], error: null, actionError: null, loaded: false }

export const tasksStore = createStore<ReadonlyMap<PlaceId, PlaceTasks>>(new Map())

export const taskFilterStore = createStore<TaskBoardFilter>({ agent: "all", query: "" })

export const taskEditorStore = createStore<TaskEditor | null>(null)

const pending = new Map<PlaceId, number>()
const generations = new Map<PlaceId, number>()

export function placeTasks(place: PlaceId | null): PlaceTasks {
  return place === null ? EMPTY : (tasksStore.get().get(place) ?? EMPTY)
}

function update(place: PlaceId, change: (previous: PlaceTasks) => PlaceTasks) {
  tasksStore.set(new Map(tasksStore.get()).set(place, change(placeTasks(place))))
}

function bump(place: PlaceId): number {
  const next = (generations.get(place) ?? 0) + 1
  generations.set(place, next)
  return next
}

async function mutate<T>(place: PlaceId, work: () => Promise<T>): Promise<T> {
  bump(place)
  pending.set(place, (pending.get(place) ?? 0) + 1)
  try {
    return await work()
  } finally {
    pending.set(place, (pending.get(place) ?? 1) - 1)
    bump(place)
  }
}

function replace(place: PlaceId, task: WorkTask) {
  update(place, (previous) => ({
    ...previous,
    actionError: null,
    tasks: previous.tasks.some((existing) => existing.id === task.id)
      ? previous.tasks.map((existing) => (existing.id === task.id ? task : existing))
      : [...previous.tasks, task],
  }))
}

export async function refreshTasks(place: PlaceId): Promise<boolean> {
  const generation = bump(place)
  const settle = (change: (previous: PlaceTasks) => PlaceTasks) => {
    if (generations.get(place) !== generation || (pending.get(place) ?? 0) > 0) return
    update(place, change)
  }
  try {
    const tasks = await listWorkTasks(place)
    settle((previous) => ({ ...previous, tasks, error: null, loaded: true }))
    return true
  } catch (failure) {
    settle((previous) => ({ ...previous, error: String(failure), loaded: true }))
    return false
  }
}

export function useTasksRefresh(places: readonly PlaceId[], active: boolean) {
  const key = places.join(",")
  useEffect(() => {
    if (key === "" || !active) return
    const connected = key.split(",")
    const refresh = () => {
      for (const place of connected) void refreshTasks(place)
    }
    refresh()
    const timer = setInterval(refresh, TASKS_INTERVAL_MS)
    return () => {
      clearInterval(timer)
    }
  }, [key, active])
}

export async function moveTask(place: PlaceId, task: number, status: WorkTaskStatus, index: number): Promise<void> {
  const before = placeTasks(place).tasks
  update(place, (previous) => ({ ...previous, tasks: applyMove(previous.tasks, task, status, index), actionError: null }))
  let failure: string | null = null
  try {
    await mutate(place, () => moveWorkTask(place, task, status, index))
  } catch (refused) {
    failure = String(refused)
    update(place, (previous) => ({ ...previous, actionError: failure }))
  }
  const refreshed = await refreshTasks(place)
  if (failure !== null && !refreshed) update(place, (previous) => ({ ...previous, tasks: before }))
}

export async function createTask(place: PlaceId, spec: WorkTaskSpec): Promise<WorkTask> {
  const created = await mutate(place, () => createWorkTask(place, spec))
  replace(place, created)
  return created
}

export async function updateTask(place: PlaceId, task: number, patch: WorkTaskPatch): Promise<WorkTask> {
  const updated = await mutate(place, () => updateWorkTask(place, task, patch))
  replace(place, updated)
  return updated
}

export async function removeTask(place: PlaceId, task: number): Promise<void> {
  await mutate(place, () => deleteWorkTask(place, task))
  update(place, (previous) => ({ ...previous, tasks: previous.tasks.filter((existing) => existing.id !== task) }))
}

export function openTaskEditor(place: PlaceId, task: WorkTask | null, status: WorkTaskStatus = "backlog") {
  taskEditorStore.set({ place, task, status })
}
