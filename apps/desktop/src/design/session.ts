import { useEffect } from "react"

import { isConnected } from "@/lib/place-status"
import { isLocalPlace, type PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { watchDesign } from "./ipc"
import { designStore, handleEvent, setPlace } from "./store"

export function designPlaces(places: readonly PlaceSnapshot[], mobile: boolean): PlaceSnapshot[] {
  return (mobile ? places.filter((snapshot) => !isLocalPlace(snapshot.place)) : places).filter(isConnected)
}

export function pickPlace(connected: readonly PlaceSnapshot[], current: string | null): string | null {
  if (current !== null && connected.some((snapshot) => snapshot.place === current)) return current
  return connected[0]?.place ?? null
}

export function useDesignPlace(mobile: boolean): { places: PlaceSnapshot[]; place: string | null } {
  const places = placesStore.use((state) => state.places)
  const current = designStore.use((state) => state.place)
  const connected = designPlaces(places, mobile)
  const wanted = pickPlace(connected, current)
  useEffect(() => {
    if (wanted !== null) setPlace(wanted)
  }, [wanted])
  return { places: connected, place: wanted }
}

const MAX_BACKOFF_MS = 10_000

export function useDesignWatch() {
  const place = designStore.use((state) => state.place)
  const project = designStore.use((state) => state.project?.id ?? null)
  useEffect(() => {
    if (place === null) return
    let alive = true
    let stop: (() => void) | null = null
    let attempt = 0
    let timer = 0
    const retry = () => {
      stop?.()
      stop = null
      if (!alive) return
      attempt += 1
      timer = window.setTimeout(start, Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt))
    }
    const start = () => {
      watchDesign(place, project, (message) => {
        if ("event" in message) {
          attempt = 0
          handleEvent(message.event)
        } else retry()
      })
        .then((unwatch) => {
          if (!alive) {
            unwatch()
            return
          }
          stop = unwatch
          if (attempt > 0) handleEvent("resync")
        })
        .catch(retry)
    }
    start()
    return () => {
      alive = false
      clearTimeout(timer)
      stop?.()
    }
  }, [place, project])
}
