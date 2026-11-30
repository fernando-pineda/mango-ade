import { describe, expect, it } from "vitest"

import { remove, single, split, type Layout } from "@/layout/tree"

import { gridFor, paneBoxes, type Grid } from "./pane-grid"

const AREA = { width: 1200, height: 800 }
const CELL = { width: 8, height: 17 }

function videoLayout() {
  const root = single("agent")
  const right = split(root, root.id, "right", "right-shell")
  if (!right) throw new Error("split failed")
  const below = split(right.layout, root.id, "down", "lower-shell")
  if (!below) throw new Error("split failed")
  return { layout: below.layout, upper: root.id, right: right.pane.id, lower: below.pane.id }
}

function resized(before: ReadonlyMap<string, Grid>, after: ReadonlyMap<string, Grid>): string[] {
  return [...after].flatMap(([id, grid]) => {
    const previous = before.get(id)
    return previous && (previous.cols !== grid.cols || previous.rows !== grid.rows) ? [id] : []
  })
}

function grids(layout: Layout, zoomed: string | null = null): Map<string, Grid> {
  return new Map([...paneBoxes(layout, zoomed, AREA)].map(([id, box]) => [id, gridFor(box, CELL)]))
}

describe("pane grids", () => {
  it("fits each pane inside its border, padding and scrollbar", () => {
    const { layout, upper, lower, right } = videoLayout()
    expect(grids(layout)).toEqual(
      new Map([
        [upper, { cols: 72, rows: 22 }],
        [lower, { cols: 72, rows: 22 }],
        [right, { cols: 72, rows: 46 }],
      ]),
    )
  })

  it("changes the grid of only the two left panes when the right pane closes", () => {
    const { layout, upper, lower, right } = videoLayout()
    const closed = remove(layout, right)
    if (!closed) throw new Error("remove failed")
    const after = grids(closed)
    expect(resized(grids(layout), after)).toEqual([upper, lower])
    expect(after.get(upper)).toEqual({ cols: 147, rows: 22 })
    expect(after.has(right)).toBe(false)
  })

  it("changes the grid of only the upper pane when the lower pane closes", () => {
    const { layout, upper, lower, right } = videoLayout()
    const closed = remove(layout, lower)
    if (!closed) throw new Error("remove failed")
    expect(resized(grids(layout), grids(closed))).toEqual([upper])
    expect(grids(closed).get(right)).toEqual(grids(layout).get(right))
  })

  it("changes the grid of only the split pane and gives the new pane its final size", () => {
    const { layout, upper, right } = videoLayout()
    const below = split(layout, right, "down", "new-shell")
    if (!below) throw new Error("split failed")
    const after = grids(below.layout)
    expect(resized(grids(layout), after)).toEqual([right])
    expect(after.get(below.pane.id)).toEqual({ cols: 72, rows: 22 })
    expect(after.get(upper)).toEqual(grids(layout).get(upper))
  })

  it("gives a zoomed pane the whole area and no grid to the hidden panes", () => {
    const { layout, upper } = videoLayout()
    expect(grids(layout, upper)).toEqual(new Map([[upper, { cols: 147, rows: 46 }]]))
  })
})
