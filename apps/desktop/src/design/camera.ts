import type { Rect } from "./types"

export type Camera = { x: number; y: number; zoom: number }
export type Size = { width: number; height: number }

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 8
export const FULL_DETAIL_PX = 140
export const MIN_DETAIL_ZOOM = 0.06

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

export function toWorld(camera: Camera, x: number, y: number): { x: number; y: number } {
  return { x: (x - camera.x) / camera.zoom, y: (y - camera.y) / camera.zoom }
}

export function zoomAt(camera: Camera, x: number, y: number, factor: number): Camera {
  const zoom = clampZoom(camera.zoom * factor)
  const world = toWorld(camera, x, y)
  return { zoom, x: x - world.x * zoom, y: y - world.y * zoom }
}

export function fit(rect: Rect, viewport: Size, padding = 64, maxZoom = 1): Camera {
  const width = Math.max(1, viewport.width - padding * 2)
  const height = Math.max(1, viewport.height - padding * 2)
  const zoom = clampZoom(Math.min(maxZoom, width / Math.max(1, rect.width), height / Math.max(1, rect.height)))
  return {
    zoom,
    x: viewport.width / 2 - (rect.x + rect.width / 2) * zoom,
    y: viewport.height / 2 - (rect.y + rect.height / 2) * zoom,
  }
}

export function visibleWorld(camera: Camera, viewport: Size, margin = 0.25): Rect {
  const width = viewport.width / camera.zoom
  const height = viewport.height / camera.zoom
  const origin = toWorld(camera, 0, 0)
  return { x: origin.x - width * margin, y: origin.y - height * margin, width: width * (1 + margin * 2), height: height * (1 + margin * 2) }
}

export function fullDetail(rect: Rect, zoom: number): boolean {
  return zoom >= MIN_DETAIL_ZOOM && Math.max(rect.width, rect.height) * zoom >= FULL_DETAIL_PX
}

export type Culled = { full: number[]; placeholders: number[] }

export function cull(candidates: readonly { id: number; bounds: Rect; nodeCount: number }[], camera: Camera, viewport: Size, budget: number): Culled {
  const center = { x: viewport.width / 2, y: viewport.height / 2 }
  const ranked = candidates
    .map((candidate) => {
      const cx = (candidate.bounds.x + candidate.bounds.width / 2) * camera.zoom + camera.x
      const cy = (candidate.bounds.y + candidate.bounds.height / 2) * camera.zoom + camera.y
      return { candidate, distance: Math.hypot(cx - center.x, cy - center.y) }
    })
    .sort((a, b) => a.distance - b.distance)
  const full: number[] = []
  const placeholders: number[] = []
  let mounted = 0
  for (const { candidate } of ranked) {
    if (fullDetail(candidate.bounds, camera.zoom) && mounted + candidate.nodeCount <= budget) {
      full.push(candidate.id)
      mounted += candidate.nodeCount
    } else {
      placeholders.push(candidate.id)
    }
  }
  return { full, placeholders }
}
