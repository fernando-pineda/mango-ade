import type { Rect } from "./types"

export type Camera = { x: number; y: number; zoom: number }
export type Size = { width: number; height: number }

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 8
export const FULL_DETAIL_PX = 32
export const KEEP_DETAIL_PX = 24
export const OVERVIEW_PX = 140
export const OVERVIEW_PAGES = 16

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

export function fullDetail(rect: Rect, zoom: number, shown = false): boolean {
  return Math.max(rect.width, rect.height) * zoom >= (shown ? KEEP_DETAIL_PX : FULL_DETAIL_PX)
}

export type Culled = { full: number[]; placeholders: number[]; deferred: boolean }

function centerDistance(bounds: Rect, camera: Camera, viewport: Size): number {
  return Math.hypot((bounds.x + bounds.width / 2) * camera.zoom + camera.x - viewport.width / 2, (bounds.y + bounds.height / 2) * camera.zoom + camera.y - viewport.height / 2)
}

export type CullLimits = { budget: number; overviewBudget?: number; newPerFrame?: number }

export function cull(candidates: readonly { id: number; bounds: Rect; nodeCount: number }[], camera: Camera, viewport: Size, { budget, overviewBudget = budget, newPerFrame = Number.POSITIVE_INFINITY }: CullLimits, shown: readonly number[] = []): Culled {
  const previous = new Set(shown)
  const crowded = candidates.length > OVERVIEW_PAGES
  const ranked = candidates
    .map((candidate) => ({ candidate, kept: previous.has(candidate.id), distance: centerDistance(candidate.bounds, camera, viewport) }))
    .sort((a, b) => Number(b.kept) - Number(a.kept) || a.distance - b.distance)
  const full: number[] = []
  const placeholders: number[] = []
  let mounted = 0
  let small = 0
  let fresh = 0
  let deferred = false
  for (const { candidate, kept } of ranked) {
    const tiny = crowded && Math.max(candidate.bounds.width, candidate.bounds.height) * camera.zoom < OVERVIEW_PX
    const fits = mounted + candidate.nodeCount <= budget && (!tiny || small + candidate.nodeCount <= overviewBudget)
    const wanted = fullDetail(candidate.bounds, camera.zoom, kept) && fits
    if (wanted && !kept && fresh >= newPerFrame) deferred = true
    if (wanted && (kept || fresh < newPerFrame)) {
      full.push(candidate.id)
      mounted += candidate.nodeCount
      if (tiny) small += candidate.nodeCount
      if (!kept) fresh += 1
    } else {
      placeholders.push(candidate.id)
    }
  }
  const byId = (a: number, b: number) => a - b
  return { full: full.sort(byId), placeholders: placeholders.sort(byId), deferred }
}

export function rankByDistance(candidates: readonly { id: number; bounds: Rect }[], camera: Camera, viewport: Size): Map<number, number> {
  return new Map(
    candidates
      .map((candidate) => ({ id: candidate.id, distance: centerDistance(candidate.bounds, camera, viewport) }))
      .sort((a, b) => a.distance - b.distance)
      .map((entry, rank) => [entry.id, rank]),
  )
}
