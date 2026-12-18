import { useEffect, useMemo, useState } from "react"

import { isLocalPlace, reconnectPlace, setAppForeground, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { isNavigatorOnline } from "@/lib/network"
import { canReconnect, isConnected } from "@/lib/place-status"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"

import { subscribeAppVisibility } from "./mobile-lifecycle"
import { isPlaceList, remotePlaces } from "./mobile-places"

export const RECONNECT_STALL_MS = 8_000
export const RESUME_GRACE_MS = 3_000

type PlaceStatus = PlaceSnapshot["status"]
export type ResumeGrace = ReadonlyMap<PlaceId, PlaceStatus>

const NO_GRACE: ResumeGrace = new Map()
const SILENT_WHILE_RESUMING = new Set<PlaceStatus["kind"]>(["connecting", "lost", "unreachable"])

export const resumeGraceStore = createStore<ResumeGrace>(NO_GRACE)

function graced(snapshot: PlaceSnapshot, grace: ResumeGrace): PlaceSnapshot {
  const lastConnected = grace.get(snapshot.place)
  if (lastConnected === undefined || !SILENT_WHILE_RESUMING.has(snapshot.status.kind)) return snapshot
  return { ...snapshot, status: lastConnected }
}

export function optimisticPlaces(places: readonly PlaceSnapshot[], grace: ResumeGrace): readonly PlaceSnapshot[] {
  if (grace.size === 0) return places
  return places.map((snapshot) => graced(snapshot, grace))
}

export function useOptimisticPlaces(places: readonly PlaceSnapshot[]): readonly PlaceSnapshot[] {
  const grace = resumeGraceStore.use((current) => current)
  return useMemo(() => optimisticPlaces(places, grace), [places, grace])
}

export type Reconnectable = { now: readonly PlaceId[]; stalling: readonly PlaceId[] }

export function reconnectablePlaces(
  online: boolean,
  target: PlaceSnapshot | undefined | readonly PlaceSnapshot[],
): Reconnectable {
  const candidates = isPlaceList(target) ? remotePlaces(target) : target === undefined ? [] : [target]
  if (isPlaceList(target) && online && candidates.some(isConnected)) return { now: [], stalling: [] }
  const now: PlaceId[] = []
  const stalling: PlaceId[] = []
  for (const snapshot of candidates) {
    if (isLocalPlace(snapshot.place)) continue
    if (canReconnect(snapshot) || (!online && isConnected(snapshot))) now.push(snapshot.place)
    else if (snapshot.status.kind === "connecting") stalling.push(snapshot.place)
  }
  return { now, stalling }
}

export function useReconnectablePlaces(
  online: boolean,
  target: PlaceSnapshot | undefined | readonly PlaceSnapshot[],
): readonly PlaceId[] {
  const { now, stalling } = reconnectablePlaces(online, target)
  const stallKey = stalling.join(",")
  const [stalled, setStalled] = useState(false)
  useEffect(() => {
    if (stallKey === "") return
    const timer = setTimeout(() => {
      setStalled(true)
    }, RECONNECT_STALL_MS)
    return () => {
      clearTimeout(timer)
      setStalled(false)
    }
  }, [stallKey])
  return stalled ? [...now, ...stalling] : now
}

export function reconnectPlaces(places: readonly PlaceId[]): void {
  for (const place of places) reconnectPlace(place).catch(report)
}

export function subscribeNetworkRecovery(places: () => readonly PlaceSnapshot[]): () => void {
  const recover = () => {
    reconnectPlaces(
      remotePlaces(places())
        .filter(canReconnect)
        .map((snapshot) => snapshot.place),
    )
  }
  window.addEventListener("online", recover)
  return () => {
    window.removeEventListener("online", recover)
  }
}

export function subscribeForegroundRecovery(places: () => readonly PlaceSnapshot[]): () => void {
  let active = document.visibilityState !== "hidden"
  let lastConnected: ResumeGrace = NO_GRACE
  let timer: ReturnType<typeof setTimeout> | undefined
  const endGrace = () => {
    clearTimeout(timer)
    timer = undefined
    resumeGraceStore.set(NO_GRACE)
  }
  setAppForeground(active).catch(report)
  const unsubscribe = subscribeAppVisibility((next) => {
    if (next === active) return
    active = next
    setAppForeground(next).catch(report)
    const remotes = remotePlaces(places())
    if (!next) {
      endGrace()
      lastConnected = new Map(remotes.filter(isConnected).map((snapshot) => [snapshot.place, snapshot.status]))
      return
    }
    if (isNavigatorOnline() && lastConnected.size > 0) {
      resumeGraceStore.set(lastConnected)
      timer = setTimeout(endGrace, RESUME_GRACE_MS)
    }
    reconnectPlaces(remotes.filter(canReconnect).map((snapshot) => snapshot.place))
  })
  return () => {
    unsubscribe()
    endGrace()
  }
}
