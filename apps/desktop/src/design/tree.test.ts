import { describe, expect, it } from "vitest"

import { layerDrop, finalIndex, slotAt } from "./reorder"
import { STARTERS } from "./starters"
import { absoluteRect, indexNodes, layerRows, selectable } from "./tree"
import type { DesignNode } from "./types"

function node(id: string, parent: string | null, kind: DesignNode["kind"] = "rect", x = 0, y = 0): DesignNode {
  return { id, parent, name: id, kind, x, y, width: 50, height: 50, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: kind === "frame" ? { breakpoint: "custom", clip: true } : null, layout: null, text: null, code: null, component: null, asset: null }
}

const nodes = [node("f", null, "frame", 100, 200), node("g", "f", "group", 10, 20), node("a", "g", "rect", 1, 2), node("b", "g"), node("c", "f"), node("f2", null, "frame", 2000)]
const index = indexNodes(nodes)

describe("layer tree", () => {
  it("lists layers top-most first and only opens expanded containers", () => {
    expect(layerRows(index, new Set()).map((row) => row.node.id)).toEqual(["f2", "f"])
    const rows = layerRows(index, new Set(["f", "g"]))
    expect(rows.map((row) => [row.node.id, row.depth])).toEqual([["f2", 0], ["f", 0], ["c", 1], ["g", 1], ["b", 2], ["a", 2]])
  })

  it("selects the child of a top-level frame unless deep, and resolves absolute geometry", () => {
    expect(selectable(index, "a", false)).toBe("g")
    expect(selectable(index, "a", true)).toBe("a")
    expect(selectable(index, "f", false)).toBe("f")
    expect(absoluteRect(index, "a")).toEqual({ x: 111, y: 222, width: 50, height: 50 })
  })

  it("computes drop targets for reorder and reparent without dropping a layer into itself", () => {
    const rows = layerRows(index, new Set(["f", "g"]))
    const inside = new Set(["c"])
    expect(layerDrop(rows, 3, 0.5, index, "c", inside)).toMatchObject({ mode: "inside", parent: "g", index: 2 })
    expect(layerDrop(rows, 4, 0.1, index, "c", inside)).toMatchObject({ mode: "above", parent: "g", index: 2 })
    expect(layerDrop(rows, 4, 0.9, index, "c", inside)).toMatchObject({ mode: "below", parent: "g", index: 1 })
    expect(layerDrop(rows, 2, 0.5, index, "c", inside)).toBeNull()
    expect(slotAt(95, 32, 10)).toBe(3)
    expect(slotAt(-40, 32, 10)).toBe(0)
    expect(finalIndex(2, 5)).toBe(4)
    expect(finalIndex(5, 2)).toBe(2)
  })
})

describe("starter templates", () => {
  it("build valid trees the daemon accepts: unique ids, existing parents, token colors", () => {
    const color = /^[A-Za-z0-9#(),.% \-_/]{1,64}$/
    for (const starter of STARTERS) {
      const built = starter.build()
      const ids = new Set(built.map((item) => item.id))
      expect(ids.size, starter.id).toBe(built.length)
      expect(built.filter((item) => item.parent === null)).toHaveLength(1)
      for (const item of built) {
        if (item.parent !== null) expect(ids.has(item.parent)).toBe(true)
        for (const value of [item.style.fill, item.style.stroke?.color]) if (value != null) expect(value).toMatch(color)
        if (item.layout !== null) expect(["frame", "group"]).toContain(item.kind)
        expect(item.text !== null).toBe(item.kind === "text")
      }
      expect(starter.build()[0]?.id).not.toBe(built[0]?.id)
    }
  })
})
