import type { Rect } from "./types"

export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const
export type Handle = (typeof HANDLES)[number]

export const MIN_SIZE = 1

export function resize(rect: Rect, handle: Handle, dx: number, dy: number, keepRatio: boolean): Rect {
  let left = rect.x
  let top = rect.y
  let right = rect.x + rect.width
  let bottom = rect.y + rect.height
  if (handle.includes("w")) left += dx
  if (handle.includes("e")) right += dx
  if (handle.includes("n")) top += dy
  if (handle.includes("s")) bottom += dy
  if (right - left < MIN_SIZE) {
    if (handle.includes("w")) left = right - MIN_SIZE
    else right = left + MIN_SIZE
  }
  if (bottom - top < MIN_SIZE) {
    if (handle.includes("n")) top = bottom - MIN_SIZE
    else bottom = top + MIN_SIZE
  }
  let next = { x: left, y: top, width: right - left, height: bottom - top }
  if (keepRatio && rect.width > 0 && rect.height > 0) {
    const ratio = rect.width / rect.height
    const corner = handle.length === 2
    const width = corner || handle === "e" || handle === "w" ? next.width : next.height * ratio
    const height = width / ratio
    next = {
      x: handle.includes("w") ? right - width : handle === "n" || handle === "s" ? rect.x + (rect.width - width) / 2 : left,
      y: handle.includes("n") ? bottom - height : handle === "e" || handle === "w" ? rect.y + (rect.height - height) / 2 : top,
      width,
      height,
    }
  }
  return next
}

export function rectFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export function round(value: number): number {
  return Math.round(value * 100) / 100
}

export function roundRect(rect: Rect): Rect {
  return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) }
}
