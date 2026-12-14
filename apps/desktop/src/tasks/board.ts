import type { ListedBot } from "@/bots/ipc"
import type { ScheduledTask } from "@/bots/scheduled-tasks"
import { botKey, type PlaceBots } from "@/bots/store"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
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

export type BotKey = ReturnType<typeof botKey>

export type AgentFilter = BotKey

export type TaskFilter = { agent: AgentFilter; query: string }

type Placed = { place: PlaceId; placeLabel: string }

export type PlacedAgent = Placed & { key: BotKey; listed: ListedBot }

export type PlacedTask = Placed & { key: string; task: WorkTask }

export type PlacedScheduled = Placed & { key: string; task: ScheduledTask }

export function placedKey(place: PlaceId, id: number): string {
  return `${place}:${String(id)}`
}

export function connectedPlaces(places: readonly PlaceSnapshot[]): PlaceSnapshot[] {
  return places.filter(isConnected)
}

export function placeAgents(places: readonly PlaceSnapshot[], byPlace: ReadonlyMap<PlaceId, PlaceBots>): PlacedAgent[] {
  return places.flatMap((snapshot) =>
    (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => ({
      key: botKey(snapshot.place, listed.bot.id),
      place: snapshot.place,
      placeLabel: snapshot.label,
      listed,
    })),
  )
}

export function placeEntries<T extends { id: number }>(
  places: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, { tasks: readonly T[] }>,
): (Placed & { key: string; task: T })[] {
  return places.flatMap((snapshot) =>
    (byPlace.get(snapshot.place)?.tasks ?? []).map((task) => ({
      key: placedKey(snapshot.place, task.id),
      place: snapshot.place,
      placeLabel: snapshot.label,
      task,
    })),
  )
}

export function firstFailure<T>(
  places: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, T>,
  pick: (state: T) => string | null,
): string | null {
  for (const snapshot of places) {
    const state = byPlace.get(snapshot.place)
    const message = state === undefined ? null : pick(state)
    if (message !== null) return `${snapshot.label}: ${message}`
  }
  return null
}

export function activeFilter(filter: TaskFilter, agents: readonly PlacedAgent[]): TaskFilter {
  const known = filter.agent === "all" || filter.agent === "unassigned" || agents.some((agent) => agent.key === filter.agent)
  return known ? filter : { ...filter, agent: "all" }
}

export function agentFilterPlace(agents: readonly PlacedAgent[], filter: AgentFilter): PlaceId | null {
  return agents.find((agent) => agent.key === filter)?.place ?? null
}

export function newTaskPlace(places: readonly PlaceSnapshot[], agents: readonly PlacedAgent[], filter: AgentFilter): PlaceId | null {
  return agentFilterPlace(agents, filter) ?? places[0]?.place ?? null
}

export function statusLabel(status: WorkTaskStatus): string {
  return COLUMNS.find((column) => column.status === status)?.label ?? status
}

export function priorityLabel(priority: WorkTaskPriority): string {
  return PRIORITIES.find((entry) => entry.priority === priority)?.label ?? priority
}

function byPosition(a: PlacedTask, b: PlacedTask): number {
  return a.task.position - b.task.position || a.place.localeCompare(b.place) || a.task.id - b.task.id
}

function statusColumn(tasks: readonly WorkTask[], status: WorkTaskStatus): WorkTask[] {
  return tasks.filter((task) => task.status === status).sort((a, b) => a.position - b.position || a.id - b.id)
}

export function ownerKey(entry: PlacedTask): BotKey | null {
  return entry.task.botId === null ? null : botKey(entry.place, entry.task.botId)
}

export function matchesFilter(entry: PlacedTask, filter: TaskFilter): boolean {
  const owner = ownerKey(entry)
  if (filter.agent === "unassigned" && owner !== null) return false
  if (filter.agent !== "all" && filter.agent !== "unassigned" && owner !== filter.agent) return false
  const query = filter.query.trim().toLowerCase()
  if (query === "") return true
  const { title, description, workerName } = entry.task
  return [title, description, workerName ?? "", entry.placeLabel].some((text) => text.toLowerCase().includes(query))
}

export function columnTasks(tasks: readonly PlacedTask[], status: WorkTaskStatus): PlacedTask[] {
  return tasks.filter((entry) => entry.task.status === status).sort(byPosition)
}

export function boardColumns(tasks: readonly PlacedTask[], filter: TaskFilter): Record<WorkTaskStatus, PlacedTask[]> {
  const shown = tasks.filter((entry) => matchesFilter(entry, filter))
  return {
    backlog: columnTasks(shown, "backlog"),
    in_progress: columnTasks(shown, "in_progress"),
    review: columnTasks(shown, "review"),
    done: columnTasks(shown, "done"),
  }
}

export function boardKey(filter: TaskFilter): string {
  return JSON.stringify([filter.agent, filter.query])
}

export function agentCounts(tasks: readonly PlacedTask[]): ReadonlyMap<BotKey | null, number> {
  const counts = new Map<BotKey | null, number>()
  for (const entry of tasks) {
    const owner = ownerKey(entry)
    counts.set(owner, (counts.get(owner) ?? 0) + 1)
  }
  return counts
}

export function columnIndex(tasks: readonly PlacedTask[], entry: PlacedTask): number {
  return columnTasks(
    tasks.filter((candidate) => candidate.place === entry.place),
    entry.task.status,
  ).findIndex((candidate) => candidate.key === entry.key)
}

export function moveIndex(tasks: readonly PlacedTask[], moving: PlacedTask, status: WorkTaskStatus, before: string | null): number {
  const column = columnTasks(tasks, status).filter((entry) => entry.key !== moving.key)
  const index = before === null ? -1 : column.findIndex((entry) => entry.key === before)
  const ahead = index < 0 ? column : column.slice(0, index)
  return ahead.filter((entry) => entry.place === moving.place).length
}

export function applyMove(tasks: readonly WorkTask[], moving: number, status: WorkTaskStatus, index: number): WorkTask[] {
  const task = tasks.find((candidate) => candidate.id === moving)
  if (task === undefined) return [...tasks]
  const column = statusColumn(tasks, status).filter((candidate) => candidate.id !== moving)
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

export function ownerOf(entry: PlacedTask, agents: readonly PlacedAgent[]): PlacedAgent | null {
  const owner = ownerKey(entry)
  return owner === null ? null : (agents.find((agent) => agent.key === owner) ?? null)
}

export function scheduledOwner(entry: PlacedScheduled, agents: readonly PlacedAgent[]): PlacedAgent | null {
  return agents.find((agent) => agent.key === botKey(entry.place, entry.task.botId)) ?? null
}

export function sortScheduled(tasks: readonly PlacedScheduled[], agents: readonly PlacedAgent[]): PlacedScheduled[] {
  const order = new Map(agents.map((agent, index) => [agent.key, index]))
  const rank = (entry: PlacedScheduled) => order.get(botKey(entry.place, entry.task.botId)) ?? 0
  return [...tasks].sort((a, b) => rank(a) - rank(b) || a.place.localeCompare(b.place) || a.task.id - b.task.id)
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
