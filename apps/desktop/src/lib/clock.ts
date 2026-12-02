import { useSyncExternalStore } from "react"

export const CLOCK_TICK_MS = 30_000

let now = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let listeningVisibility = false

function isHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden"
}

function tick() {
  now = Date.now()
  for (const listener of listeners) listener()
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

function startTimer() {
  if (timer !== null || listeners.size === 0 || isHidden()) return
  timer = setInterval(tick, CLOCK_TICK_MS)
}

function onVisibilityChange() {
  if (isHidden()) {
    stopTimer()
  } else if (listeners.size > 0) {
    tick()
    startTimer()
  }
}

export function subscribeClock(listener: () => void): () => void {
  listeners.add(listener)
  if (!listeningVisibility && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange)
    listeningVisibility = true
  }
  startTimer()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopTimer()
      if (listeningVisibility && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange)
        listeningVisibility = false
      }
    }
  }
}

export function getClockNow(): number {
  return now
}

export function useNow(): number {
  return useSyncExternalStore(subscribeClock, getClockNow, getClockNow)
}
