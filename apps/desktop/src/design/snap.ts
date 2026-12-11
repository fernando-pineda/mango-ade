import type { Rect } from "./types"

export type Guide = { axis: "x" | "y"; at: number; from: number; to: number }
export type Snapped = { dx: number; dy: number; guides: Guide[] }

function stops(rect: Rect, axis: "x" | "y"): number[] {
  return axis === "x" ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width] : [rect.y, rect.y + rect.height / 2, rect.y + rect.height]
}

function snapAxis(moving: Rect, targets: readonly Rect[], axis: "x" | "y", threshold: number): { delta: number; guides: Guide[] } {
  let best: { delta: number; at: number } | null = null
  const own = stops(moving, axis)
  for (const target of targets) {
    for (const stop of stops(target, axis)) {
      for (const edge of own) {
        const delta = stop - edge
        if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: stop }
      }
    }
  }
  const spacing = spacingSnap(moving, targets, axis, threshold)
  if (spacing !== null && (best === null || Math.abs(spacing.delta) < Math.abs(best.delta))) return spacing
  if (best === null) return { delta: 0, guides: [] }
  const delta = best.delta
  const at = best.at
  const shifted = axis === "x" ? { ...moving, x: moving.x + delta } : { ...moving, y: moving.y + delta }
  const guides: Guide[] = []
  for (const target of targets) {
    if (!stops(target, axis).some((stop) => Math.abs(stop - at) < 0.01)) continue
    const cross = axis === "x" ? [shifted.y, shifted.y + shifted.height, target.y, target.y + target.height] : [shifted.x, shifted.x + shifted.width, target.x, target.x + target.width]
    guides.push({ axis, at, from: Math.min(...cross), to: Math.max(...cross) })
  }
  return { delta, guides }
}

function spacingSnap(moving: Rect, targets: readonly Rect[], axis: "x" | "y", threshold: number): { delta: number; guides: Guide[] } | null {
  const start = (rect: Rect) => (axis === "x" ? rect.x : rect.y)
  const size = (rect: Rect) => (axis === "x" ? rect.width : rect.height)
  const overlapping = targets.filter((target) =>
    axis === "x" ? target.y < moving.y + moving.height && moving.y < target.y + target.height : target.x < moving.x + moving.width && moving.x < target.x + target.width,
  )
  const before = overlapping.filter((target) => start(target) + size(target) <= start(moving) + threshold).sort((a, b) => start(b) - start(a))
  const after = overlapping.filter((target) => start(target) >= start(moving) + size(moving) - threshold).sort((a, b) => start(a) - start(b))
  const left = before[0]
  const right = after[0]
  if (left === undefined || right === undefined) return null
  const free = start(right) - (start(left) + size(left)) - size(moving)
  const target = start(left) + size(left) + free / 2
  const delta = target - start(moving)
  if (Math.abs(delta) > threshold || free < 0) return null
  const gap = free / 2
  const cross = axis === "x" ? moving.y + moving.height / 2 : moving.x + moving.width / 2
  const firstStart = start(left) + size(left)
  return {
    delta,
    guides: [
      { axis: axis === "x" ? "y" : "x", at: cross, from: firstStart, to: firstStart + gap },
      { axis: axis === "x" ? "y" : "x", at: cross, from: start(right) - gap, to: start(right) },
    ],
  }
}

export function snap(moving: Rect, targets: readonly Rect[], threshold: number): Snapped {
  const x = snapAxis(moving, targets, "x", threshold)
  const y = snapAxis(moving, targets, "y", threshold)
  return { dx: x.delta, dy: y.delta, guides: [...x.guides, ...y.guides] }
}
