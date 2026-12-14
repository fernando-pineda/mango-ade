import { describe, expect, it } from "vitest"

import { cull, fit, fullDetail, rankByDistance, toWorld, visibleWorld, zoomAt } from "./camera"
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
    const overviewCamera = fit({ x: 0, y: 0, width: 25600, height: 22000 }, { width: 1200, height: 800 })
    const overview = cull(pages, overviewCamera, { width: 1200, height: 800 }, { budget: 600 })
    expect(overview.full).toHaveLength(40)
    expect(overview.placeholders).toHaveLength(280)
    const microscopic = cull(pages, { x: 0, y: 0, zoom: 0.01 }, { width: 1200, height: 800 }, { budget: 9000 })
    expect(microscopic.full).toHaveLength(0)
    expect(microscopic.placeholders).toHaveLength(320)
    const close = { x: 0, y: 0, zoom: 0.5 }
    const visible = cull(pages.slice(0, 4), close, { width: 1600, height: 1000 }, { budget: 30 })
    expect(visible.full).toEqual([0, 1])
    expect(visible.placeholders).toEqual([2, 3])
    expect(fullDetail({ x: 0, y: 0, width: 1440, height: 900 }, 0.015)).toBe(false)
    expect(fullDetail({ x: 0, y: 0, width: 1440, height: 900 }, 0.05)).toBe(true)
  })

  it("keeps mobile screens in full detail at overview zoom levels", () => {
    const screens = Array.from({ length: 5 }, (_, index) => ({ id: index + 5, bounds: { x: index * 470, y: 0, width: 390, height: 844 }, nodeCount: 40 }))
    for (const zoom of [0.75, 0.36, 0.22, 0.16, 0.07, 0.04]) {
      expect(cull(screens, { x: 0, y: 0, zoom }, { width: 1440, height: 900 }, { budget: 9000 }).full).toEqual([5, 6, 7, 8, 9])
    }
  })

  it("returns pages in id order whatever their distance to the viewport center", () => {
    const pages = [3, 1, 2].map((id) => ({ id, bounds: { x: id * 500, y: 0, width: 400, height: 400 }, nodeCount: 1 }))
    const left = cull(pages, { x: 0, y: 0, zoom: 0.5 }, { width: 300, height: 300 }, { budget: 100 })
    const right = cull(pages, { x: -700, y: 0, zoom: 0.5 }, { width: 300, height: 300 }, { budget: 100 })
    expect(left.full).toEqual([1, 2, 3])
    expect(right.full).toEqual([1, 2, 3])
    expect(cull(pages, { x: -700, y: 0, zoom: 0.5 }, { width: 300, height: 300 }, { budget: 2 }).full).toEqual([2, 3])
  })

  it("keeps a shown page detailed until it shrinks well below the threshold", () => {
    const page = [{ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 500 }, nodeCount: 1 }]
    const camera = { x: 0, y: 0, zoom: 0.028 }
    expect(cull(page, camera, { width: 800, height: 600 }, { budget: 100 }).full).toEqual([])
    expect(cull(page, camera, { width: 800, height: 600 }, { budget: 100 }, [1]).full).toEqual([1])
    expect(cull(page, { ...camera, zoom: 0.02 }, { width: 800, height: 600 }, { budget: 100 }, [1]).full).toEqual([])
  })

  it("keeps already detailed pages at the budget edge while panning instead of swapping them", () => {
    const pages = [1, 2, 3].map((id) => ({ id, bounds: { x: id * 500, y: 0, width: 400, height: 400 }, nodeCount: 10 }))
    const viewport = { width: 300, height: 300 }
    const start = cull(pages, { x: -300, y: 0, zoom: 0.5 }, viewport, { budget: 20 })
    expect(start.full).toEqual([1, 2])
    const panned = cull(pages, { x: -700, y: 0, zoom: 0.5 }, viewport, { budget: 20 }, start.full)
    expect(panned.full).toEqual([1, 2])
    expect(cull(pages, { x: -700, y: 0, zoom: 0.5 }, viewport, { budget: 20 }).full).toEqual([2, 3])
  })

  it("turns only a few new pages detailed per frame and asks for another pass", () => {
    const pages = Array.from({ length: 10 }, (_, index) => ({ id: index, bounds: { x: index * 500, y: 0, width: 400, height: 400 }, nodeCount: 10 }))
    const camera = { x: 0, y: 0, zoom: 0.5 }
    const first = cull(pages, camera, { width: 3000, height: 800 }, { budget: 9000, newPerFrame: 4 })
    expect(first.full).toHaveLength(4)
    expect(first.deferred).toBe(true)
    const second = cull(pages, camera, { width: 3000, height: 800 }, { budget: 9000, newPerFrame: 4 }, first.full)
    expect(second.full).toHaveLength(8)
    const third = cull(pages, camera, { width: 3000, height: 800 }, { budget: 9000, newPerFrame: 4 }, second.full)
    expect(third.full).toHaveLength(10)
    expect(third.deferred).toBe(false)
  })

  it("caps crowded overviews of small pages with the overview budget", () => {
    const pages = Array.from({ length: 20 }, (_, index) => ({ id: index, bounds: { x: index * 500, y: 0, width: 400, height: 400 }, nodeCount: 10 }))
    expect(cull(pages, { x: 0, y: 0, zoom: 0.2 }, { width: 3000, height: 800 }, { budget: 9000, overviewBudget: 30 }).full).toHaveLength(3)
    expect(cull(pages, { x: 0, y: 0, zoom: 0.5 }, { width: 6000, height: 800 }, { budget: 9000, overviewBudget: 30 }).full).toHaveLength(20)
    const screens = pages.slice(0, 5).map((page) => ({ ...page, nodeCount: 300 }))
    expect(cull(screens, { x: 0, y: 0, zoom: 0.2 }, { width: 3000, height: 800 }, { budget: 9000, overviewBudget: 1200 }).full).toHaveLength(5)
    expect([...rankByDistance(pages.slice(0, 3), { x: 0, y: 0, zoom: 0.5 }, { width: 200, height: 200 }).keys()]).toEqual([0, 1, 2])
  })
})
