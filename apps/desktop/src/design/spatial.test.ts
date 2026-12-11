import { describe, expect, it } from "vitest"

import { cull, fit, fullDetail, toWorld, visibleWorld, zoomAt } from "./camera"
import { intersects, SpatialGrid } from "./spatial"
import type { Rect } from "./types"

function seeded(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

describe("spatial index", () => {
  it("returns exactly the rects a brute force scan finds", () => {
    const random = seeded(7)
    const grid = new SpatialGrid<number>(1024)
    const rects: Rect[] = []
    for (let id = 0; id < 1000; id += 1) {
      const rect = { x: random() * 40000 - 20000, y: random() * 40000 - 20000, width: 100 + random() * 3000, height: 100 + random() * 2000 }
      rects.push(rect)
      grid.insert(id, rect)
    }
    for (let probe = 0; probe < 50; probe += 1) {
      const area = { x: random() * 40000 - 20000, y: random() * 40000 - 20000, width: random() * 8000, height: random() * 6000 }
      const expected = rects.flatMap((rect, id) => (intersects(rect, area) ? [id] : [])).sort((a, b) => a - b)
      expect(grid.query(area).sort((a, b) => a - b)).toEqual(expected)
    }
  })
})

describe("camera", () => {
  it("zooms toward the cursor and fits a rect inside the viewport", () => {
    const camera = { x: 120, y: -40, zoom: 0.5 }
    const before = toWorld(camera, 300, 200)
    const after = zoomAt(camera, 300, 200, 1.8)
    expect(toWorld(after, 300, 200).x).toBeCloseTo(before.x)
    expect(toWorld(after, 300, 200).y).toBeCloseTo(before.y)
    const fitted = fit({ x: 0, y: 0, width: 1440, height: 900 }, { width: 1000, height: 700 }, 50)
    const view = visibleWorld(fitted, { width: 1000, height: 700 }, 0)
    expect(view.x).toBeLessThanOrEqual(0)
    expect(view.x + view.width).toBeGreaterThanOrEqual(1440)
  })

  it("mounts only the nearest detailed pages within the node budget and keeps the rest as placeholders", () => {
    const pages = Array.from({ length: 320 }, (_, index) => ({ id: index, bounds: { x: (index % 16) * 1600, y: Math.floor(index / 16) * 1100, width: 1440, height: 900 }, nodeCount: 15 }))
    const overview = cull(pages, fit({ x: 0, y: 0, width: 25600, height: 22000 }, { width: 1200, height: 800 }), { width: 1200, height: 800 }, 9000)
    expect(overview.full).toHaveLength(0)
    expect(overview.placeholders).toHaveLength(320)
    const close = { x: 0, y: 0, zoom: 0.5 }
    const visible = cull(pages.slice(0, 4), close, { width: 1600, height: 1000 }, 30)
    expect([...visible.full].sort()).toEqual([0, 1])
    expect([...visible.placeholders].sort()).toEqual([2, 3])
    expect(fullDetail({ x: 0, y: 0, width: 1440, height: 900 }, 0.05)).toBe(false)
    expect(fullDetail({ x: 0, y: 0, width: 1440, height: 900 }, 0.2)).toBe(true)
  })
})
