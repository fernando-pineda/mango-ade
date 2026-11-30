import { createStore } from "@/lib/store"
import type { SessionKey } from "@/layout/tree"
import { loadPlaces, onPlace, type PlaceId, type PlaceSnapshot, type Session } from "@/lib/ipc"

export type { SessionKey }

export type SessionEntry = {
  key: SessionKey
  place: PlaceId
  placeLabel: string
  parentKey: SessionKey | null
  agentKey: SessionKey
  session: Session
}

type PlacesState = {
  places: readonly PlaceSnapshot[]
  sessions: ReadonlyMap<SessionKey, SessionEntry>
  displays: ReadonlySet<PlaceId>
  desktops: ReadonlySet<PlaceId>
}

const PLACE_ORDER: Record<PlaceId, number> = { host: 0, local: 1 }

export function sessionKey(place: PlaceId, id: number): SessionKey {
  return `${place}:${String(id)}`
}

export function placeOf(key: SessionKey): PlaceId | null {
  const place = key.slice(0, key.indexOf(":"))
  return place === "host" || place === "local" ? place : null
}

function index(places: readonly PlaceSnapshot[]): ReadonlyMap<SessionKey, SessionEntry> {
  const entries = new Map<SessionKey, SessionEntry>()
  for (const snapshot of places) {
    const byId = new Map(snapshot.sessions.map((session) => [session.id, session]))
    for (const session of snapshot.sessions) {
      let agent = session
      for (let parent = byId.get(agent.parent ?? -1); parent; parent = byId.get(agent.parent ?? -1)) {
        agent = parent
      }
      const parentKnown = session.parent !== null && byId.has(session.parent)
      entries.set(sessionKey(snapshot.place, session.id), {
        key: sessionKey(snapshot.place, session.id),
        place: snapshot.place,
        placeLabel: snapshot.label,
        parentKey: parentKnown && session.parent !== null ? sessionKey(snapshot.place, session.parent) : null,
        agentKey: sessionKey(snapshot.place, agent.id),
        session,
      })
    }
  }
  return entries
}

export function subtreeSize(sessions: ReadonlyMap<SessionKey, SessionEntry>, key: SessionKey): number {
  let size = 1
  for (const entry of sessions.values()) {
    if (entry.parentKey === key) size += subtreeSize(sessions, entry.key)
  }
  return size
}

export const placesStore = createStore<PlacesState>({
  places: [],
  sessions: new Map(),
  displays: new Set(),
  desktops: new Set(),
})

export function displaysOf(displays: ReadonlySet<PlaceId>): (key: SessionKey) => boolean {
  return (key) => {
    const place = placeOf(key)
    return place !== null && displays.has(place)
  }
}

export function hasDisplay(key: SessionKey): boolean {
  return displaysOf(placesStore.get().displays)(key)
}

function known(
  places: ReadonlySet<PlaceId>,
  snapshot: PlaceSnapshot,
  flag: "display" | "desktop",
): ReadonlySet<PlaceId> {
  if (snapshot.status.kind !== "connected" || snapshot.status[flag] === places.has(snapshot.place)) return places
  const next = new Set(places)
  if (snapshot.status[flag]) next.add(snapshot.place)
  else next.delete(snapshot.place)
  return next
}

function merge(snapshot: PlaceSnapshot) {
  const places = [...placesStore.get().places.filter((known) => known.place !== snapshot.place), snapshot].toSorted(
    (a, b) => PLACE_ORDER[a.place] - PLACE_ORDER[b.place],
  )
  const { displays, desktops } = placesStore.get()
  placesStore.set({
    places,
    sessions: index(places),
    displays: known(displays, snapshot, "display"),
    desktops: known(desktops, snapshot, "desktop"),
  })
}

export async function startPlaces(): Promise<void> {
  const updated = new Set<PlaceId>()
  await onPlace((snapshot) => {
    updated.add(snapshot.place)
    merge(snapshot)
  })
  for (const snapshot of await loadPlaces()) {
    if (!updated.has(snapshot.place)) merge(snapshot)
  }
}
