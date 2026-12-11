import { describe, expect, it } from "vitest"

import { resize, rectFromPoints } from "./geometry"
import { snap } from "./snap"

describe("snap guides", () => {
  it("snaps edges and centers to siblings within the threshold and reports guides", () => {
    const sibling = { x: 100, y: 100, width: 200, height: 100 }
    const moving = { x: 303, y: 250, width: 100, height: 50 }
    const snapped = snap(moving, [sibling], 6)
    expect(snapped.dx).toBe(-3)
    expect(snapped.guides.some((guide) => guide.axis === "x" && guide.at === 300)).toBe(true)
    const centered = snap({ x: 148, y: 400, width: 100, height: 40 }, [sibling], 6)
    expect(centered.dx).toBe(2)
    expect(snap({ x: 500, y: 500, width: 10, height: 10 }, [sibling], 6)).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it("snaps to equal spacing between two neighbours", () => {
    const left = { x: 0, y: 0, width: 100, height: 100 }
    const right = { x: 400, y: 0, width: 100, height: 100 }
    const snapped = snap({ x: 197, y: 10, width: 100, height: 80 }, [left, right], 6)
    expect(snapped.dx).toBe(3)
    expect(snapped.guides.filter((guide) => guide.axis === "y" && guide.to - guide.from === 100)).toHaveLength(2)
  })
})

describe("resize handles", () => {
  it("moves only the dragged edges, keeps a minimum size and can keep the ratio", () => {
    const rect = { x: 10, y: 10, width: 200, height: 100 }
    expect(resize(rect, "se", 20, 10, false)).toEqual({ x: 10, y: 10, width: 220, height: 110 })
    expect(resize(rect, "nw", 20, 10, false)).toEqual({ x: 30, y: 20, width: 180, height: 90 })
    expect(resize(rect, "w", 500, 0, false).width).toBe(1)
    const ratio = resize(rect, "se", 100, 0, true)
    expect(ratio.width / ratio.height).toBeCloseTo(2)
    expect(rectFromPoints({ x: 50, y: 5 }, { x: 10, y: 25 })).toEqual({ x: 10, y: 5, width: 40, height: 20 })
  })
})
