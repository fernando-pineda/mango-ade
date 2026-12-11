import { createStore } from "@/lib/store"

import { fit, zoomAt, type Camera, type Size } from "./camera"
import type { Rect } from "./types"

export const cameraStore = createStore<Camera>({ x: 0, y: 0, zoom: 0.25 })

export const previewStore = createStore<{ page: number; frame: string } | null>(null)

let viewport: Size = { width: 1, height: 1 }
let animation = 0

export function setViewportSize(size: Size) {
  viewport = size
}

export function viewportSize(): Size {
  return viewport
}

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function moveCamera(target: Camera, animate = false) {
  cancelAnimationFrame(animation)
  if (!animate || reducedMotion()) {
    cameraStore.set(target)
    return
  }
  const from = cameraStore.get()
  const started = performance.now()
  const duration = 220
  const step = (now: number) => {
    const t = Math.min(1, (now - started) / duration)
    const eased = 1 - Math.pow(1 - t, 3)
    const zoom = from.zoom * Math.pow(target.zoom / from.zoom, eased)
    cameraStore.set({ zoom, x: from.x + (target.x - from.x) * eased, y: from.y + (target.y - from.y) * eased })
    if (t < 1) animation = requestAnimationFrame(step)
  }
  animation = requestAnimationFrame(step)
}

export function fitRect(rect: Rect | null, animate = true) {
  if (rect === null) return
  moveCamera(fit(rect, viewport), animate)
}

export function zoomBy(factor: number) {
  moveCamera(zoomAt(cameraStore.get(), viewport.width / 2, viewport.height / 2, factor), true)
}

export function zoomTo(zoom: number) {
  const camera = cameraStore.get()
  zoomBy(zoom / camera.zoom)
}
