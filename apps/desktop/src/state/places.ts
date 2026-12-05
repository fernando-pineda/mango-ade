import { createStore } from "@/lib/store"
import type { SessionKey } from "@/layout/tree"
import {
  DEFAULT_HOST_PLACE_ID,
  LOCAL_PLACE_ID,
  PLACE_ID_PATTERN,
  loadPlaces,
  onPlace,
  onPlaceRemoved,
  type PlaceId,
  type PlaceSnapshot,
  type Session,
} from "@/lib/ipc"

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
}

let remoteOrder: PlaceId[] = []

export function placeRank(place: PlaceId): number {
  if (place === DEFAULT_HOST_PLACE_ID) return 0
  if (place === LOCAL_PLACE_ID) return 2
  return 1
}

function comparePlaces(a: PlaceSnapshot, b: PlaceSnapshot): number {
  const rank = placeRank(a.place) - placeRank(b.place)
  if (rank !== 0) return rank
  if (placeRank(a.place) !== 1) return 0
  const aIndex = remoteOrder.indexOf(a.place)
  const bIndex = remoteOrder.indexOf(b.place)
  if (aIndex === -1 && bIndex === -1) return 0
  if (aIndex === -1) return 1
  if (bIndex === -1) return -1
  return aIndex - bIndex
}

function rememberRemotes(places: readonly PlaceSnapshot[]): void {
  const known = new Set(remoteOrder)
  for (const snapshot of places) {
    if (placeRank(snapshot.place) !== 1 || known.has(snapshot.place)) continue
    remoteOrder.push(snapshot.place)
    known.add(snapshot.place)
  }
}

export function sessionKey(place: PlaceId, id: number): SessionKey {
  return `${place}:${String(id)}`
}

export function placeOf(key: SessionKey): PlaceId | null {
  const separator = key.indexOf(":")
  if (separator <= 0) return null
  const place = key.slice(0, separator)
  return PLACE_ID_PATTERN.test(place) ? place : null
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

export function ownedSessionCount(
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  place: PlaceId,
  bot: number,
  terminal: number | null,
): number {
  let count = 0
  for (const entry of sessions.values()) {
    if (entry.place === place && entry.session.ownerBot === bot && entry.session.id !== terminal) count += 1
  }
  return count
}

export const placesStore = createStore<PlacesState>({ places: [], sessions: new Map(), displays: new Set() })

export function displaysOf(displays: ReadonlySet<PlaceId>): (key: SessionKey) => boolean {
  return (key) => {
    const place = placeOf(key)
    return place !== null && displays.has(place)
  }
}

export function hasDisplay(key: SessionKey): boolean {
  return displaysOf(placesStore.get().displays)(key)
}

function knownDisplays(displays: ReadonlySet<PlaceId>, snapshot: PlaceSnapshot): ReadonlySet<PlaceId> {
  if (snapshot.status.kind !== "connected" || snapshot.status.display === displays.has(snapshot.place)) return displays
  const next = new Set(displays)
  if (snapshot.status.display) next.add(snapshot.place)
  else next.delete(snapshot.place)
  return next
}

function merge(snapshot: PlaceSnapshot) {
  rememberRemotes([snapshot])
  const places = [...placesStore.get().places.filter((known) => known.place !== snapshot.place), snapshot].toSorted(
    comparePlaces,
  )
  placesStore.set({ places, sessions: index(places), displays: knownDisplays(placesStore.get().displays, snapshot) })
}

export function removePlace(place: PlaceId): void {
  const state = placesStore.get()
  const places = state.places.filter((snapshot) => snapshot.place !== place)
  const sessions = new Map(state.sessions)
  for (const [key, entry] of sessions) {
    if (entry.place === place) sessions.delete(key)
  }
  const displays = new Set(state.displays)
  displays.delete(place)
  remoteOrder = remoteOrder.filter((known) => known !== place)
  placesStore.set({ places, sessions, displays })
}

export async function startPlaces(): Promise<void> {
  const updated = new Set<PlaceId>()
  const removed = new Set<PlaceId>()
  remoteOrder = []
  await onPlace((snapshot) => {
    updated.add(snapshot.place)
    removed.delete(snapshot.place)
    merge(snapshot)
  })
  await onPlaceRemoved((place) => {
    updated.delete(place)
    removed.add(place)
    removePlace(place)
  })
  const loaded = (await loadPlaces()).filter((snapshot) => !removed.has(snapshot.place))
  const backendOrder = loaded.map((snapshot) => snapshot.place)
  const liveOnly = remoteOrder.filter((place) => !backendOrder.includes(place))
  remoteOrder = [...backendOrder.filter((place) => placeRank(place) === 1), ...liveOnly]
  rememberRemotes(loaded)
  for (const snapshot of loaded) {
    if (!updated.has(snapshot.place) && !removed.has(snapshot.place)) merge(snapshot)
  }
}
