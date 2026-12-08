import type { IBuffer, IModes } from "@xterm/xterm"

import type { Box, Grid } from "@/terminal/pane-grid"

import { LEFT_EDGE_SWIPE_PX } from "./mobile-viewport"

type MouseTrackingMode = IModes["mouseTrackingMode"]
export type MouseEncoding = "DEFAULT" | "SGR" | "SGR_PIXELS"

export type TouchPoint = {
  readonly identifier: number
  readonly clientX: number
  readonly clientY: number
}

type ClientRectLike = {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

type BufferState = {
  readonly type: IBuffer["type"]
  readonly viewportY: number
  readonly baseY: number
}

export type TouchTarget = {
  getRect: () => ClientRectLike | null
  getCellSize: () => Box | null
  getGridSize: () => Grid
  getBufferState: () => BufferState
  getMouseMode: () => MouseTrackingMode
  getMouseEncoding: () => MouseEncoding
  isApplicationCursorKeys: () => boolean
  scrollLines: (lines: number) => void
  sendInput: (bytes: Uint8Array) => void
  openLinkAt: (col: number, row: number, urlsOnly?: boolean) => boolean
  focus: () => void
  now?: () => number
  requestFrame?: (callback: (time: number) => void) => number
  cancelFrame?: (id: number) => void
}

const TAP_MAX_MOVE_PX = 10
const TAP_MAX_DURATION_MS = 350
const X10_MAX_COORD = 223
const MIN_INERTIA_VELOCITY_PX_MS = 0.15
const STOP_INERTIA_VELOCITY_PX_MS = 0.04
const MAX_INERTIA_VELOCITY_PX_MS = 3.5
const INERTIA_DECAY_MS = 220
const INERTIA_STALE_MS = 80
const MAX_FRAME_DT_MS = 48

const encoder = new TextEncoder()

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function cellFromClientPoint(
  clientX: number,
  clientY: number,
  rect: ClientRectLike,
  cols: number,
  rows: number,
  cell: Box | null,
): { col: number; row: number } {
  const safeCols = Math.max(1, cols)
  const safeRows = Math.max(1, rows)
  const cellWidth = cell && cell.width > 0 ? cell.width : Math.max(1, rect.width / safeCols)
  const cellHeight = cell && cell.height > 0 ? cell.height : Math.max(1, rect.height / safeRows)
  const col = clamp(Math.floor((clientX - rect.left) / cellWidth) + 1, 1, safeCols)
  const row = clamp(Math.floor((clientY - rect.top) / cellHeight) + 1, 1, safeRows)
  return { col, row }
}

function encodeX10Mouse(buttonCode: number, col: number, row: number): Uint8Array {
  const cx = clamp(col, 1, X10_MAX_COORD)
  const cy = clamp(row, 1, X10_MAX_COORD)
  return new Uint8Array([0x1b, 0x5b, 0x4d, 32 + buttonCode, 32 + cx, 32 + cy])
}

export function encodeMouseTap(
  col: number,
  row: number,
  mode: MouseTrackingMode,
  encoding: MouseEncoding,
): Uint8Array[] {
  if (mode === "none") return []
  if (encoding === "DEFAULT") {
    const press = encodeX10Mouse(0, col, row)
    return mode === "x10" ? [press] : [press, encodeX10Mouse(3, col, row)]
  }
  const press = encoder.encode(`\x1b[<0;${String(col)};${String(row)}M`)
  if (mode === "x10") return [press]
  const release = encoder.encode(`\x1b[<0;${String(col)};${String(row)}m`)
  return [press, release]
}

export function encodeMouseWheel(
  direction: "up" | "down",
  col: number,
  row: number,
  encoding: MouseEncoding,
): Uint8Array {
  const code = direction === "up" ? 64 : 65
  if (encoding === "DEFAULT") return encodeX10Mouse(code, col, row)
  return encoder.encode(`\x1b[<${String(code)};${String(col)};${String(row)}M`)
}

export function encodeAlternateScroll(
  direction: "up" | "down",
  count: number,
  applicationCursorKeys: boolean,
): Uint8Array {
  if (count <= 0) return new Uint8Array()
  const prefix = applicationCursorKeys ? "\x1bO" : "\x1b["
  const suffix = direction === "up" ? "A" : "B"
  return encoder.encode(`${prefix}${suffix}`.repeat(count))
}

function findTouch(list: ArrayLike<TouchPoint>, id: number): TouchPoint | null {
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (item && item.identifier === id) return item
  }
  return null
}

export function attachMobileTerminalTouch(container: HTMLElement, target: TouchTarget): () => void {
  const now = target.now ?? (() => performance.now())
  const requestFrame = target.requestFrame ?? ((cb) => window.requestAnimationFrame(cb))
  const cancelFrame =
    target.cancelFrame ??
    ((id) => {
      window.cancelAnimationFrame(id)
    })

  let activeId: number | null = null
  let startX = 0
  let startY = 0
  let lastX = 0
  let lastY = 0
  let startTime = 0
  let lastMoveTime = 0
  let dragged = false
  let remainderPx = 0
  let velocityPxMs = 0
  let inertiaFrame: number | null = null

  const stopInertia = () => {
    if (inertiaFrame !== null) {
      cancelFrame(inertiaFrame)
      inertiaFrame = null
    }
  }

  const resetGesture = () => {
    activeId = null
    dragged = false
    remainderPx = 0
    velocityPxMs = 0
  }

  const cellHeightPx = (): number => {
    const cell = target.getCellSize()
    if (cell && cell.height > 0) return cell.height
    const rect = target.getRect()
    const { rows } = target.getGridSize()
    if (rect && rect.height > 0 && rows > 0) return rect.height / rows
    return 16
  }

  const cellAt = (clientX: number, clientY: number): { col: number; row: number } => {
    const rect = target.getRect()
    const { cols, rows } = target.getGridSize()
    if (!rect) return { col: 1, row: 1 }
    return cellFromClientPoint(clientX, clientY, rect, cols, rows, target.getCellSize())
  }

  const applyScrollLines = (lines: number, clientX: number, clientY: number) => {
    if (lines === 0) return
    const mouseMode = target.getMouseMode()
    const buffer = target.getBufferState()
    if (mouseMode !== "none") {
      const direction = lines < 0 ? "up" : "down"
      const encoding = target.getMouseEncoding()
      const { col, row } = cellAt(clientX, clientY)
      const steps = Math.abs(lines)
      for (let i = 0; i < steps; i += 1) target.sendInput(encodeMouseWheel(direction, col, row, encoding))
      return
    }
    if (buffer.type === "alternate") {
      const direction = lines < 0 ? "up" : "down"
      target.sendInput(encodeAlternateScroll(direction, Math.abs(lines), target.isApplicationCursorKeys()))
      return
    }
    target.scrollLines(lines)
  }

  const startInertia = (initialVelocity: number) => {
    let velocity = clamp(initialVelocity, -MAX_INERTIA_VELOCITY_PX_MS, MAX_INERTIA_VELOCITY_PX_MS)
    let carryPx = 0
    let previousTime = now()

    const step = (frameTime: number) => {
      inertiaFrame = null
      const dt = clamp(frameTime - previousTime, 1, MAX_FRAME_DT_MS)
      previousTime = frameTime
      const buffer = target.getBufferState()
      if (buffer.type !== "normal" || target.getMouseMode() !== "none") return

      const stepPx = carryPx - velocity * dt
      const lineHeight = cellHeightPx()
      const lines = Math.trunc(stepPx / lineHeight)
      carryPx = stepPx - lines * lineHeight

      if (lines !== 0) {
        if ((lines < 0 && buffer.viewportY <= 0) || (lines > 0 && buffer.viewportY >= buffer.baseY)) return
        target.scrollLines(lines)
      }

      velocity *= Math.exp(-dt / INERTIA_DECAY_MS)
      if (Math.abs(velocity) < STOP_INERTIA_VELOCITY_PX_MS) return
      inertiaFrame = requestFrame(step)
    }

    inertiaFrame = requestFrame(step)
  }

  const onTouchStart = (event: TouchEvent) => {
    stopInertia()
    if (event.touches.length !== 1) {
      resetGesture()
      return
    }
    const touch = event.touches[0]
    if (!touch || touch.clientX <= LEFT_EDGE_SWIPE_PX) {
      resetGesture()
      return
    }
    activeId = touch.identifier
    startX = touch.clientX
    startY = touch.clientY
    lastX = touch.clientX
    lastY = touch.clientY
    startTime = now()
    lastMoveTime = startTime
    dragged = false
    remainderPx = 0
    velocityPxMs = 0
  }

  const onTouchMove = (event: TouchEvent) => {
    if (activeId === null) return
    if (event.touches.length !== 1) {
      resetGesture()
      return
    }
    const touch = findTouch(event.touches, activeId)
    if (!touch) return

    const dxTotal = touch.clientX - startX
    const dyTotal = touch.clientY - startY
    if (!dragged && Math.hypot(dxTotal, dyTotal) >= TAP_MAX_MOVE_PX) dragged = true

    const dy = touch.clientY - lastY
    const currentTime = now()
    const dt = Math.max(1, currentTime - lastMoveTime)
    const instantVelocity = dy / dt
    velocityPxMs = velocityPxMs === 0 ? instantVelocity : velocityPxMs * 0.4 + instantVelocity * 0.6

    lastX = touch.clientX
    lastY = touch.clientY
    lastMoveTime = currentTime

    event.preventDefault()
    event.stopPropagation()

    const lineHeight = cellHeightPx()
    const totalPx = remainderPx - dy
    const lines = Math.trunc(totalPx / lineHeight)
    remainderPx = totalPx - lines * lineHeight
    if (lines !== 0) applyScrollLines(lines, touch.clientX, touch.clientY)
  }

  const onTouchEnd = (event: TouchEvent) => {
    if (activeId === null) return
    const touch = findTouch(event.changedTouches, activeId)
    if (!touch) return

    const endTime = now()
    const duration = endTime - startTime
    const totalMove = Math.hypot(touch.clientX - startX, touch.clientY - startY)
    const wasDragged = dragged
    const releaseVelocity = endTime - lastMoveTime <= INERTIA_STALE_MS ? velocityPxMs : 0
    const tapX = touch.clientX || lastX
    const tapY = touch.clientY || lastY
    resetGesture()

    if (!wasDragged && totalMove < TAP_MAX_MOVE_PX && duration < TAP_MAX_DURATION_MS) {
      event.preventDefault()
      event.stopPropagation()
      const { col, row } = cellAt(tapX, tapY)
      const mouseMode = target.getMouseMode()
      if (mouseMode !== "none") {
        if (target.openLinkAt(col, row, true)) return
        const payloads = encodeMouseTap(col, row, mouseMode, target.getMouseEncoding())
        for (const payload of payloads) target.sendInput(payload)
        return
      }
      if (!target.openLinkAt(col, row)) target.focus()
      return
    }

    if (
      wasDragged &&
      target.getMouseMode() === "none" &&
      target.getBufferState().type === "normal" &&
      Math.abs(releaseVelocity) >= MIN_INERTIA_VELOCITY_PX_MS
    ) {
      startInertia(releaseVelocity)
    }
  }

  const onTouchCancel = () => {
    stopInertia()
    resetGesture()
  }

  container.addEventListener("touchstart", onTouchStart, { passive: true })
  container.addEventListener("touchmove", onTouchMove, { passive: false })
  container.addEventListener("touchend", onTouchEnd, { passive: false })
  container.addEventListener("touchcancel", onTouchCancel, { passive: true })

  return () => {
    stopInertia()
    container.removeEventListener("touchstart", onTouchStart)
    container.removeEventListener("touchmove", onTouchMove)
    container.removeEventListener("touchend", onTouchEnd)
    container.removeEventListener("touchcancel", onTouchCancel)
  }
}