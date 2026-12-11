import type { ListedBot } from "@/bots/ipc"
import type { PlaceId } from "@/lib/ipc"
import { sessionKey, type SessionEntry, type SessionKey } from "@/state/places"

import type { WorkTask, WorkTaskPatch, WorkTaskPriority, WorkTaskSpec, WorkTaskStatus } from "./ipc"

export const COLUMNS: readonly { status: WorkTaskStatus; label: string }[] = [
  { status: "backlog", label: "Backlog" },
  { status: "in_progress", label: "In Progress" },
  { status: "review", label: "Review" },
  { status: "done", label: "Done" },
]

export const PRIORITIES: readonly { priority: WorkTaskPriority; label: string }[] = [
  { priority: "low", label: "Low" },
  { priority: "medium", label: "Medium" },
  { priority: "high", label: "High" },
]

export type AgentFilter = number | "all" | "unassigned"

export type TaskFilter = { agent: AgentFilter; query: string }

export function statusLabel(status: WorkTaskStatus): string {
  return COLUMNS.find((column) => column.status === status)?.label ?? status
}

export function priorityLabel(priority: WorkTaskPriority): string {
  return PRIORITIES.find((entry) => entry.priority === priority)?.label ?? priority
}

function byPosition(a: WorkTask, b: WorkTask): number {
  return a.position - b.position || a.id - b.id
}

export function matchesFilter(task: WorkTask, filter: TaskFilter): boolean {
  if (filter.agent === "unassigned" && task.botId !== null) return false
  if (typeof filter.agent === "number" && task.botId !== filter.agent) return false
  const query = filter.query.trim().toLowerCase()
  if (query === "") return true
  return [task.title, task.description, task.workerName ?? ""].some((text) => text.toLowerCase().includes(query))
}

export function columnTasks(tasks: readonly WorkTask[], status: WorkTaskStatus): WorkTask[] {
  return tasks.filter((task) => task.status === status).sort(byPosition)
}

export function boardColumns(tasks: readonly WorkTask[], filter: TaskFilter): Record<WorkTaskStatus, WorkTask[]> {
  const shown = tasks.filter((task) => matchesFilter(task, filter))
  return {
    backlog: columnTasks(shown, "backlog"),
    in_progress: columnTasks(shown, "in_progress"),
    review: columnTasks(shown, "review"),
    done: columnTasks(shown, "done"),
  }
}

export function boardKey(place: PlaceId | null, filter: TaskFilter): string {
  return JSON.stringify([place, filter.agent, filter.query])
}

export function agentCounts(tasks: readonly WorkTask[]): ReadonlyMap<number | null, number> {
  const counts = new Map<number | null, number>()
  for (const task of tasks) counts.set(task.botId, (counts.get(task.botId) ?? 0) + 1)
  return counts
}

export function moveIndex(tasks: readonly WorkTask[], moving: number, status: WorkTaskStatus, before: number | null): number {
  const column = columnTasks(tasks, status).filter((task) => task.id !== moving)
  const index = before === null ? -1 : column.findIndex((task) => task.id === before)
  return index < 0 ? column.length : index
}

export function applyMove(tasks: readonly WorkTask[], moving: number, status: WorkTaskStatus, index: number): WorkTask[] {
  const task = tasks.find((candidate) => candidate.id === moving)
  if (task === undefined) return [...tasks]
  const column = columnTasks(tasks, status).filter((candidate) => candidate.id !== moving)
  column.splice(Math.min(index, column.length), 0, { ...task, status })
  const positions = new Map(column.map((candidate, position) => [candidate.id, position]))
  return tasks.map((candidate) =>
    positions.has(candidate.id)
      ? { ...candidate, status: candidate.id === moving ? status : candidate.status, position: positions.get(candidate.id) ?? 0 }
      : candidate,
  )
}

export function workerKey(place: PlaceId, task: WorkTask): SessionKey | null {
  return task.workerSessionId === null ? null : sessionKey(place, task.workerSessionId)
}

export function liveWorker(
  place: PlaceId,
  task: WorkTask,
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
): SessionEntry | null {
  const key = workerKey(place, task)
  return key === null ? null : (sessions.get(key) ?? null)
}

export function workerLabel(task: WorkTask, live: SessionEntry | null): string | null {
  if (task.workerSessionId === null) return null
  return live?.session.name ?? task.workerName ?? `Session ${String(task.workerSessionId)}`
}

export function ownerOf(task: WorkTask, bots: readonly ListedBot[]): ListedBot | null {
  return task.botId === null ? null : (bots.find((listed) => listed.bot.id === task.botId) ?? null)
}

export function taskPatch(task: WorkTask, spec: WorkTaskSpec): WorkTaskPatch {
  const patch: WorkTaskPatch = {}
  if (spec.title !== task.title) patch.title = spec.title
  if (spec.description !== task.description) patch.description = spec.description
  if (spec.status !== task.status) patch.status = spec.status
  if (spec.priority !== task.priority) patch.priority = spec.priority
  if (spec.botId !== task.botId) patch.botId = spec.botId
  if (spec.workerSessionId !== task.workerSessionId) patch.workerSessionId = spec.workerSessionId
  return patch
}

export function emptySpec(status: WorkTaskStatus, botId: number | null): WorkTaskSpec {
  return { title: "", description: "", status, priority: "medium", botId, workerSessionId: null, workerName: null }
}

export function specOf(task: WorkTask): WorkTaskSpec {
  const { title, description, status, priority, botId, workerSessionId, workerName } = task
  return { title, description, status, priority, botId, workerSessionId, workerName }
}
