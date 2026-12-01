import type { Box } from "@/terminal/pane-grid"

const DEFAULT_DEBOUNCE_MS = 180
const DEFAULT_MIN_PX = 80
const DEFAULT_SUBPIXEL_EPSILON_PX = 1

export type MobileFitScheduler = {
  fitImmediate: (box: Box) => void
  schedule: (box: Box) => void
  setPaused: (paused: boolean) => void
  dispose: () => void
}

export function createMobileFitScheduler({
  debounceMs = DEFAULT_DEBOUNCE_MS,
  minWidth = DEFAULT_MIN_PX,
  minHeight = DEFAULT_MIN_PX,
  subpixelEpsilon = DEFAULT_SUBPIXEL_EPSILON_PX,
  applyFit,
}: {
  debounceMs?: number
  minWidth?: number
  minHeight?: number
  subpixelEpsilon?: number
  applyFit: (box: Box) => void
}): MobileFitScheduler {
  let paused = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let latestBox: Box | null = null
  let appliedBox: Box | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const isUsable = (box: Box) => box.width >= minWidth && box.height >= minHeight

  const isSameAsApplied = (box: Box) =>
    appliedBox !== null &&
    Math.abs(box.width - appliedBox.width) < subpixelEpsilon &&
    Math.abs(box.height - appliedBox.height) < subpixelEpsilon

  const commit = (box: Box) => {
    appliedBox = box
    applyFit(box)
  }

  const fitImmediate = (box: Box) => {
    latestBox = box
    clearTimer()
    if (paused || !isUsable(box) || isSameAsApplied(box)) return
    commit(box)
  }

  const schedule = (box: Box) => {
    latestBox = box
    clearTimer()
    if (paused || !isUsable(box) || isSameAsApplied(box)) return
    timer = setTimeout(() => {
      timer = null
      if (paused || latestBox === null || !isUsable(latestBox) || isSameAsApplied(latestBox)) return
      commit(latestBox)
    }, debounceMs)
  }

  const setPaused = (nextPaused: boolean) => {
    if (nextPaused === paused) return
    paused = nextPaused
    if (paused) {
      clearTimer()
      return
    }
    if (latestBox !== null) schedule(latestBox)
  }

  const dispose = () => {
    clearTimer()
  }

  return { fitImmediate, schedule, setPaused, dispose }
}