export const STICK_DISTANCE_PX = 96

export type ScrollSnapshot = { top: number; height: number; scrollHeight: number }

export function snapshotOf(element: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">): ScrollSnapshot {
  return { top: element.scrollTop, height: element.clientHeight, scrollHeight: element.scrollHeight }
}

export function nextStick(stick: boolean, previous: ScrollSnapshot, current: ScrollSnapshot): boolean {
  if (current.height !== previous.height || current.scrollHeight < previous.scrollHeight) return stick
  if (current.top < previous.top) return false
  return current.scrollHeight - current.height - current.top < STICK_DISTANCE_PX
}

export type StickTracker = { pin: () => void; dispose: () => void }

export function trackStickToBottom(element: HTMLElement): StickTracker {
  let stick = true
  let snapshot = snapshotOf(element)

  const scrollToBottom = () => {
    element.scrollTo({ top: element.scrollHeight })
    snapshot = snapshotOf(element)
  }
  const onScroll = () => {
    const current = snapshotOf(element)
    stick = nextStick(stick, snapshot, current)
    snapshot = current
  }
  const resize = new ResizeObserver(() => {
    snapshot = snapshotOf(element)
    if (stick) scrollToBottom()
  })

  resize.observe(element)
  if (element.firstElementChild !== null) resize.observe(element.firstElementChild)
  element.addEventListener("scroll", onScroll, { passive: true })
  scrollToBottom()

  return {
    pin: () => {
      if (stick) scrollToBottom()
    },
    dispose: () => {
      resize.disconnect()
      element.removeEventListener("scroll", onScroll)
    },
  }
}
