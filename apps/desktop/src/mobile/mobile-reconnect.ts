import { useEffect, useState } from "react"

import { isLocalPlace, reconnectPlace, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { canReconnect, isConnected } from "@/lib/place-status"
import { report } from "@/lib/report"

import { isPlaceList, remotePlaces } from "./mobile-places"

export const RECONNECT_STALL_MS = 8_000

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
