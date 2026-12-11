export const STICK_DISTANCE_PX = 96

export type ScrollSnapshot = { top: number; height: number; scrollHeight: number }

export function snapshotOf(element: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">): ScrollSnapshot {
  return { top: element.scrollTop, height: element.clientHeight, scrollHeight: element.scrollHeight }
}

export function distanceToBottom(snapshot: ScrollSnapshot): number {
  return snapshot.scrollHeight - snapshot.height - snapshot.top
}

export function nextStick(stick: boolean, previous: ScrollSnapshot, current: ScrollSnapshot): boolean {
  if (current.height !== previous.height || current.scrollHeight < previous.scrollHeight) return stick
  const distance = distanceToBottom(current)
  if (distance <= 0) return true
  if (current.top < previous.top) return false
  return stick || distance < STICK_DISTANCE_PX
}

const PAGE_UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"])

export type StickTracker = { pin: () => void; follow: () => void; dispose: () => void }

export function trackStickToBottom(element: HTMLElement): StickTracker {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
  let stick = true
  let animating = false
  let armed = false
  let settleFrame = 0
  let snapshot = snapshotOf(element)

  const armAfterQuietFrames = () => {
    cancelAnimationFrame(settleFrame)
    settleFrame = requestAnimationFrame(() => {
      settleFrame = requestAnimationFrame(() => {
        armed = true
      })
    })
  }
  const scrollToBottom = (smooth: boolean) => {
    const distance = distanceToBottom(snapshotOf(element))
    const glide = smooth && distance > 0 && !reducedMotion.matches
    animating = glide
    element.scrollTo({ top: element.scrollHeight, behavior: glide ? "smooth" : "instant" })
    snapshot = snapshotOf(element)
  }
  const glidesToBottom = () => armed && distanceToBottom(snapshotOf(element)) <= element.clientHeight
  const cancelGlide = () => {
    if (!animating) return
    animating = false
    element.scrollTo({ top: element.scrollTop, behavior: "instant" })
    snapshot = snapshotOf(element)
  }
  const onScroll = () => {
    const current = snapshotOf(element)
    stick = nextStick(stick, snapshot, current)
    if (distanceToBottom(current) < 1) animating = false
    snapshot = current
  }
  const onScrollEnd = () => {
    animating = false
  }
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) cancelGlide()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (PAGE_UP_KEYS.has(event.key)) cancelGlide()
  }
  const viewportResize = new ResizeObserver(() => {
    snapshot = snapshotOf(element)
    if (stick) scrollToBottom(animating)
  })
  const contentResize = new ResizeObserver(() => {
    snapshot = snapshotOf(element)
    if (!armed) armAfterQuietFrames()
    if (stick) scrollToBottom(glidesToBottom())
  })

  viewportResize.observe(element)
  if (element.firstElementChild !== null) contentResize.observe(element.firstElementChild)
  element.addEventListener("scroll", onScroll, { passive: true })
  element.addEventListener("scrollend", onScrollEnd, { passive: true })
  element.addEventListener("wheel", onWheel, { passive: true })
  element.addEventListener("touchstart", cancelGlide, { passive: true })
  element.addEventListener("pointerdown", cancelGlide, { passive: true })
  element.addEventListener("keydown", onKeyDown)
  scrollToBottom(false)
  armAfterQuietFrames()

  return {
    pin: () => {
      if (stick) scrollToBottom(glidesToBottom())
    },
    follow: () => {
      stick = true
      scrollToBottom(true)
    },
    dispose: () => {
      cancelAnimationFrame(settleFrame)
      viewportResize.disconnect()
      contentResize.disconnect()
      element.removeEventListener("scroll", onScroll)
      element.removeEventListener("scrollend", onScrollEnd)
      element.removeEventListener("wheel", onWheel)
      element.removeEventListener("touchstart", cancelGlide)
      element.removeEventListener("pointerdown", cancelGlide)
      element.removeEventListener("keydown", onKeyDown)
    },
  }
}

const trackers = new Map<string, StickTracker>()

export function registerStickTracker(key: string, tracker: StickTracker): () => void {
  trackers.set(key, tracker)
  return () => {
    if (trackers.get(key) === tracker) trackers.delete(key)
  }
}

export function followTranscript(key: string) {
  trackers.get(key)?.follow()
}
