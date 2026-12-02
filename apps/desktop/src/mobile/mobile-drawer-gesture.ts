export const DRAWER_TOUCH_SLOP_PX = 10
export const DRAWER_CLOSE_OFFSET_PX = -72
export const DRAWER_CLOSE_VELOCITY_PX_S = -300
const DIRECTION_LOCK_RATIO = 1.15
const STALE_VELOCITY_MS = 80

export type DrawerGestureAxis = "idle" | "pending" | "horizontal" | "vertical"

export type DrawerTouchPoint = {
  readonly identifier: number
  readonly clientX: number
  readonly clientY: number
}

export type DrawerGestureTarget = {
  getWidth: () => number
  onOffsetChange: (offset: number, dragging: boolean) => void
  onClose: () => void
  now?: () => number
}

export function clampDrawerOffset(offset: number, width: number): number {
  const safeWidth = Math.max(0, width)
  const clamped = Math.max(-safeWidth, Math.min(0, offset))
  return clamped === 0 ? 0 : clamped
}

function findTouch(list: ArrayLike<DrawerTouchPoint>, id: number): DrawerTouchPoint | null {
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (item && item.identifier === id) return item
  }
  return null
}

export function attachMobileDrawerGesture(panel: HTMLElement, target: DrawerGestureTarget): () => void {
  const now = target.now ?? (() => performance.now())

  let activeId: number | null = null
  let axis: DrawerGestureAxis = "idle"
  let startX = 0
  let startY = 0
  let lastX = 0
  let lastMoveTime = 0
  let offset = 0
  let velocityPxS = 0
  let activeDrag = false

  const emitOffset = (nextOffset: number, dragging: boolean) => {
    if (nextOffset === offset && dragging === activeDrag) return
    offset = nextOffset
    activeDrag = dragging
    target.onOffsetChange(nextOffset, dragging)
  }

  const resetGesture = () => {
    const wasDragging = activeDrag
    activeId = null
    axis = "idle"
    velocityPxS = 0
    if (wasDragging || offset !== 0) emitOffset(0, false)
  }

  const onTouchStart = (event: TouchEvent) => {
    resetGesture()
    if (event.touches.length !== 1) return
    const touch = event.touches[0]
    if (!touch) return
    activeId = touch.identifier
    axis = "pending"
    startX = touch.clientX
    startY = touch.clientY
    lastX = touch.clientX
    lastMoveTime = now()
  }

  const onTouchMove = (event: TouchEvent) => {
    if (activeId === null || axis === "idle") return
    if (event.touches.length !== 1) {
      resetGesture()
      return
    }
    const touch = findTouch(event.touches, activeId)
    if (!touch) return

    if (axis === "vertical") return

    const dxTotal = touch.clientX - startX
    const dyTotal = touch.clientY - startY

    if (axis === "pending") {
      if (Math.hypot(dxTotal, dyTotal) < DRAWER_TOUCH_SLOP_PX) return
      if (dxTotal < 0 && Math.abs(dxTotal) > Math.abs(dyTotal) * DIRECTION_LOCK_RATIO) {
        axis = "horizontal"
      } else {
        axis = "vertical"
        return
      }
    }

    event.preventDefault()

    const currentTime = now()
    const dt = currentTime - lastMoveTime
    if (dt > 0) {
      const instantVelocity = ((touch.clientX - lastX) / dt) * 1000
      velocityPxS = velocityPxS === 0 ? instantVelocity : velocityPxS * 0.4 + instantVelocity * 0.6
    }
    lastX = touch.clientX
    lastMoveTime = currentTime

    emitOffset(clampDrawerOffset(dxTotal, target.getWidth()), true)
  }

  const onTouchEnd = (event: TouchEvent) => {
    if (activeId === null) return
    const touch = findTouch(event.changedTouches, activeId)
    if (!touch) return

    const wasHorizontal = axis === "horizontal"
    const endOffset = offset
    const releaseVelocity = now() - lastMoveTime <= STALE_VELOCITY_MS ? velocityPxS : 0
    resetGesture()

    if (!wasHorizontal) return
    if (endOffset < DRAWER_CLOSE_OFFSET_PX || releaseVelocity < DRAWER_CLOSE_VELOCITY_PX_S) {
      target.onClose()
    }
  }

  const onTouchCancel = () => {
    resetGesture()
  }

  panel.addEventListener("touchstart", onTouchStart, { passive: true })
  panel.addEventListener("touchmove", onTouchMove, { passive: false })
  panel.addEventListener("touchend", onTouchEnd, { passive: true })
  panel.addEventListener("touchcancel", onTouchCancel, { passive: true })

  return () => {
    resetGesture()
    panel.removeEventListener("touchstart", onTouchStart)
    panel.removeEventListener("touchmove", onTouchMove)
    panel.removeEventListener("touchend", onTouchEnd)
    panel.removeEventListener("touchcancel", onTouchCancel)
  }
}