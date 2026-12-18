import type { ListedBot } from "@/bots/ipc"
import type { ScheduledTask } from "@/bots/scheduled-tasks"
import { botKey, type PlaceBots } from "@/bots/store"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"

export type BotKey = ReturnType<typeof botKey>

export type AgentFilter = BotKey

type Placed = { place: PlaceId; placeLabel: string }

export type PlacedAgent = Placed & { key: BotKey; listed: ListedBot }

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

export function activeFilter(filter: AgentFilter, agents: readonly PlacedAgent[]): AgentFilter {
  return filter === "all" || agents.some((agent) => agent.key === filter) ? filter : "all"
}

export function scheduledOwnerKey(entry: PlacedScheduled): BotKey {
  return botKey(entry.place, entry.task.botId)
}

export function filterScheduled(tasks: readonly PlacedScheduled[], filter: AgentFilter): PlacedScheduled[] {
  return filter === "all" ? [...tasks] : tasks.filter((entry) => scheduledOwnerKey(entry) === filter)
}

export function scheduledCounts(tasks: readonly PlacedScheduled[]): ReadonlyMap<BotKey, number> {
  const counts = new Map<BotKey, number>()
  for (const entry of tasks) {
    const owner = scheduledOwnerKey(entry)
    counts.set(owner, (counts.get(owner) ?? 0) + 1)
  }
  return counts
}

export function scheduledOwner(entry: PlacedScheduled, agents: readonly PlacedAgent[]): PlacedAgent | null {
  return agents.find((agent) => agent.key === scheduledOwnerKey(entry)) ?? null
}

export function sortScheduled(tasks: readonly PlacedScheduled[], agents: readonly PlacedAgent[]): PlacedScheduled[] {
  const order = new Map(agents.map((agent, index) => [agent.key, index]))
  const rank = (entry: PlacedScheduled) => order.get(scheduledOwnerKey(entry)) ?? 0
  return [...tasks].sort((a, b) => rank(a) - rank(b) || a.place.localeCompare(b.place) || a.task.id - b.task.id)
}
