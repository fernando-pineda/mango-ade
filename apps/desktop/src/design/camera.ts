export type Cam = { x: number; y: number; scale: number }
export type Size = { width: number; height: number }
export type Box = { x: number; y: number; width: number; height: number }

export const MIN_SCALE = 0.05
export const MAX_SCALE = 4
export const ZOOM_STEP = 1.25
const RUBBER = 0.55
const DECEL = 0.997
const LN_DECEL = Math.log(DECEL)
const BOUND_OMEGA = 0.015
const ZOOM_OMEGA = 0.022
const FLING_MIN_SPEED = 0.08
const MAX_FLING_SPEED = 4.5
const RHO = 1.42

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function stepSpring(x: number, v: number, target: number, omega: number, dt: number): [number, number] {
  const dx = x - target
  const decay = Math.exp(-omega * dt)
  const a = v + omega * dx
  return [target + (dx + a * dt) * decay, (v - a * omega * dt) * decay]
}

export function rubberBand(overflow: number, dimension: number): number {
  const d = Math.max(dimension, 0.001)
  return (overflow * d * RUBBER) / (d + RUBBER * overflow)
}

export function bounds(scale: number, view: Size, viewport: Size) {
  const contentW = view.width * scale
  const contentH = view.height * scale
  const keepX = Math.min(contentW * 0.5, Math.max(80, viewport.width * 0.25))
  const keepY = Math.min(contentH * 0.5, Math.max(80, viewport.height * 0.25))
  return { minX: keepX - contentW, maxX: viewport.width - keepX, minY: keepY - contentH, maxY: viewport.height - keepY }
}

export function elastic(raw: number, min: number, max: number, dimension: number): number {
  if (raw < min) return min - rubberBand(min - raw, dimension)
  if (raw > max) return max + rubberBand(raw - max, dimension)
  return raw
}

export function fitCam(view: Size, viewport: Size): Cam {
  const scale = clamp(Math.min(1, (viewport.width - 24) / view.width, (viewport.height - 24) / view.height), MIN_SCALE, MAX_SCALE)
  return { scale, x: (viewport.width - view.width * scale) / 2, y: Math.max(12, (viewport.height - view.height * scale) / 2) }
}

export function focusCam(box: Box, viewport: Size, margin = 48): Cam {
  const scale = clamp(Math.min(1, (viewport.width - margin) / box.width, (viewport.height - margin) / box.height), MIN_SCALE, MAX_SCALE)
  return { scale, x: viewport.width / 2 - (box.x + box.width / 2) * scale, y: viewport.height / 2 - (box.y + box.height / 2) * scale }
}

export function zoomAround(cam: Cam, scale: number, sx: number, sy: number): Cam {
  const next = clamp(scale, MIN_SCALE, MAX_SCALE)
  const wx = (sx - cam.x) / cam.scale
  const wy = (sy - cam.y) / cam.scale
  return { scale: next, x: sx - wx * next, y: sy - wy * next }
}

export function toWorld(cam: Cam, sx: number, sy: number): [number, number] {
  return [(sx - cam.x) / cam.scale, (sy - cam.y) / cam.scale]
}

export type Flight = { at: (t: number) => Cam; duration: number }

export function flight(from: Cam, to: Cam, viewport: Size): Flight {
  const { width, height } = viewport
  const ux0 = (width / 2 - from.x) / from.scale
  const uy0 = (height / 2 - from.y) / from.scale
  const w0 = width / from.scale
  const ux1 = (width / 2 - to.x) / to.scale
  const uy1 = (height / 2 - to.y) / to.scale
  const w1 = width / to.scale
  const dx = ux1 - ux0
  const dy = uy1 - uy0
  const d1 = Math.hypot(dx, dy)
  const place = (cx: number, cy: number, w: number): Cam => {
    const scale = clamp(width / w, MIN_SCALE, MAX_SCALE)
    return { scale, x: width / 2 - cx * scale, y: height / 2 - cy * scale }
  }
  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
  if (d1 < 1e-3) {
    const s = Math.abs(Math.log(w1 / w0)) / RHO
    const direction = w1 < w0 ? -1 : 1
    return {
      duration: clamp(s * 240, 200, 420),
      at: (t) => (t >= 1 ? to : place(ux0, uy0, w0 * Math.exp(direction * RHO * s * ease(t)))),
    }
  }
  const rho2 = RHO * RHO
  const b0 = (w1 * w1 - w0 * w0 + rho2 * rho2 * d1 * d1) / (2 * w0 * rho2 * d1)
  const b1 = (w1 * w1 - w0 * w0 - rho2 * rho2 * d1 * d1) / (2 * w1 * rho2 * d1)
  const r0 = Math.asinh(-b0)
  const r1 = Math.asinh(-b1)
  const s = Math.abs(r1 - r0) / RHO
  const cosh0 = Math.cosh(r0)
  const sinh0 = Math.sinh(r0)
  return {
    duration: clamp(s * 260, 240, 520),
    at: (t) => {
      if (t >= 1) return to
      const r = RHO * ease(t) * s + r0
      const u = (w0 / (rho2 * d1)) * (cosh0 * Math.tanh(r) - sinh0)
      return place(ux0 + u * dx, uy0 + u * dy, (w0 * cosh0) / Math.cosh(r))
    },
  }
}

type Motion =
  | { mode: "flight"; plan: Flight; start: number }
  | { mode: "inertia"; vx: number; vy: number; last: number }
  | { mode: "zoom"; target: number; v: number; sx: number; sy: number; wx: number; wy: number; last: number }

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

export class Camera {
  cam: Cam = { x: 0, y: 0, scale: 1 }
  viewport: Size = { width: 0, height: 0 }
  view: Size = { width: 1, height: 1 }
  following = true
  private motion: Motion | null = null
  private frame = 0
  private readonly listeners = new Set<(cam: Cam) => void>()

  subscribe(listener: (cam: Cam) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private commit() {
    for (const listener of this.listeners) listener(this.cam)
  }

  set(cam: Cam) {
    this.cam = cam
    this.commit()
  }

  stop() {
    this.motion = null
    if (this.frame !== 0) cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private schedule() {
    if (this.frame === 0) this.frame = requestAnimationFrame((now) => {
      this.frame = 0
      this.step(now)
    })
  }

  limits() {
    return bounds(this.cam.scale, this.view, this.viewport)
  }

  outOfBounds(): boolean {
    const b = this.limits()
    return this.cam.x < b.minX - 0.5 || this.cam.x > b.maxX + 0.5 || this.cam.y < b.minY - 0.5 || this.cam.y > b.maxY + 0.5
  }

  flyTo(target: Cam, animate = true) {
    this.stop()
    const same = Math.hypot(target.x - this.cam.x, target.y - this.cam.y) < 0.5 && Math.abs(target.scale - this.cam.scale) < 0.0005
    if (!animate || reduced() || same || this.viewport.width <= 0) {
      this.set(target)
      return
    }
    this.motion = { mode: "flight", plan: flight(this.cam, target, this.viewport), start: performance.now() }
    this.schedule()
  }

  resetZoom() {
    const [wx, wy] = toWorld(this.cam, this.viewport.width / 2, this.viewport.height / 2)
    this.following = false
    this.flyTo({ scale: 1, x: this.viewport.width / 2 - wx, y: this.viewport.height / 2 - wy })
  }

  centerOn(wx: number, wy: number) {
    this.following = false
    this.stop()
    this.set({ ...this.cam, x: this.viewport.width / 2 - wx * this.cam.scale, y: this.viewport.height / 2 - wy * this.cam.scale })
  }

  pinchTo(cam: Cam) {
    this.following = false
    this.set(cam)
  }

  fit(animate = true) {
    this.following = true
    this.flyTo(fitCam(this.view, this.viewport), animate)
  }

  focus(box: Box, animate = true) {
    this.following = false
    this.flyTo(focusCam(box, this.viewport), animate)
  }

  dragTo(x: number, y: number) {
    this.following = false
    this.stop()
    const b = this.limits()
    this.set({ ...this.cam, x: elastic(x, b.minX, b.maxX, this.viewport.width), y: elastic(y, b.minY, b.maxY, this.viewport.height) })
  }

  panBy(dx: number, dy: number) {
    this.following = false
    this.stop()
    const b = this.limits()
    const soft = (value: number, delta: number, min: number, max: number) => {
      const next = value - delta
      return next < min || next > max ? value - delta * 0.25 : next
    }
    const x = clamp(soft(this.cam.x, dx, b.minX, b.maxX), b.minX - this.viewport.width * 0.35, b.maxX + this.viewport.width * 0.35)
    const y = clamp(soft(this.cam.y, dy, b.minY, b.maxY), b.minY - this.viewport.height * 0.35, b.maxY + this.viewport.height * 0.35)
    this.set({ ...this.cam, x, y })
  }

  zoomTo(scale: number, sx: number, sy: number, smooth: boolean) {
    this.following = false
    const target = clamp(scale, MIN_SCALE, MAX_SCALE)
    if (!smooth || reduced()) {
      this.stop()
      this.set(zoomAround(this.cam, target, sx, sy))
      return
    }
    const [wx, wy] = toWorld(this.cam, sx, sy)
    const v = this.motion?.mode === "zoom" ? this.motion.v : 0
    this.stop()
    this.motion = { mode: "zoom", target: Math.log(target), v, sx, sy, wx, wy, last: performance.now() }
    this.schedule()
  }

  zoomStep(direction: 1 | -1) {
    const base = this.motion?.mode === "zoom" ? Math.exp(this.motion.target) : this.cam.scale
    this.zoomTo(direction > 0 ? base * ZOOM_STEP : base / ZOOM_STEP, this.viewport.width / 2, this.viewport.height / 2, true)
  }

  release(vx: number, vy: number) {
    const speed = Math.hypot(vx, vy)
    const limited = speed > MAX_FLING_SPEED ? MAX_FLING_SPEED / speed : 1
    if (reduced()) {
      this.settle()
      return
    }
    if (!this.outOfBounds() && speed < FLING_MIN_SPEED) return
    this.motion = { mode: "inertia", vx: vx * limited, vy: vy * limited, last: performance.now() }
    this.schedule()
  }

  settle() {
    if (!this.outOfBounds()) return
    if (reduced()) {
      const b = this.limits()
      this.set({ ...this.cam, x: clamp(this.cam.x, b.minX, b.maxX), y: clamp(this.cam.y, b.minY, b.maxY) })
      return
    }
    this.motion = { mode: "inertia", vx: 0, vy: 0, last: performance.now() }
    this.schedule()
  }

  private step(now: number) {
    const motion = this.motion
    if (motion === null) return
    if (motion.mode === "flight") {
      const t = Math.min(1, (now - motion.start) / motion.plan.duration)
      this.cam = motion.plan.at(t)
      if (t >= 1) this.motion = null
    } else if (motion.mode === "zoom") {
      const dt = clamp(now - motion.last, 1, 32)
      motion.last = now
      const [log, v] = stepSpring(Math.log(this.cam.scale), motion.v, motion.target, ZOOM_OMEGA, dt)
      motion.v = v
      const scale = clamp(Math.exp(log), MIN_SCALE, MAX_SCALE)
      this.cam = { scale, x: motion.sx - motion.wx * scale, y: motion.sy - motion.wy * scale }
      if (Math.abs(log - motion.target) < 0.0004 && Math.abs(v) < 0.00005) {
        const final = Math.exp(motion.target)
        this.cam = { scale: final, x: motion.sx - motion.wx * final, y: motion.sy - motion.wy * final }
        this.motion = null
        this.settle()
      }
    } else {
      const dt = clamp(now - motion.last, 1, 32)
      motion.last = now
      const b = this.limits()
      const decay = DECEL ** dt
      const factor = (decay - 1) / LN_DECEL
      let { x, y } = this.cam
      if (x < b.minX || x > b.maxX) [x, motion.vx] = stepSpring(x, motion.vx, clamp(x, b.minX, b.maxX), BOUND_OMEGA, dt)
      else {
        x += motion.vx * factor
        motion.vx *= decay
      }
      if (y < b.minY || y > b.maxY) [y, motion.vy] = stepSpring(y, motion.vy, clamp(y, b.minY, b.maxY), BOUND_OMEGA, dt)
      else {
        y += motion.vy * factor
        motion.vy *= decay
      }
      this.cam = { ...this.cam, x, y }
      const rest = Math.abs(x - clamp(x, b.minX, b.maxX)) < 0.05 && Math.abs(y - clamp(y, b.minY, b.maxY)) < 0.05 && Math.hypot(motion.vx, motion.vy) < 0.005
      if (rest) {
        this.cam = { ...this.cam, x: clamp(x, b.minX, b.maxX), y: clamp(y, b.minY, b.maxY) }
        this.motion = null
      }
    }
    this.commit()
    if (this.motion !== null) this.schedule()
  }
}
