import { describe, expect, it } from "vitest"

import { clampRatio, neighbor, panes, prune, remove, replace, resize, single, split, type Layout } from "./tree"

function threePanes() {
  const root = single("a")
  const right = split(root, root.id, "right", "b")
  if (!right) throw new Error("split failed")
  const below = split(right.layout, right.pane.id, "down", "c")
  if (!below) throw new Error("split failed")
  return { layout: below.layout, a: root.id, b: right.pane.id, c: below.pane.id }
}

describe("layout tree", () => {
  it("ignores a split of an unknown pane", () => {
    expect(split(single("a"), "missing", "right", "b")).toBeNull()
  })

  it("refuses to remove the last pane", () => {
    const root = single("a")
    expect(remove(root, root.id)).toBeNull()
  })

  it("collapses the parent split into the sibling on remove", () => {
    const { layout, b, c, a } = threePanes()
    const removed = remove(layout, b)
    expect(removed && panes(removed).map((pane) => pane.id)).toEqual([a, c])
    expect(removed?.kind).toBe("split")
    if (removed?.kind === "split") expect(removed.second).toMatchObject({ id: c, kind: "pane" })
  })

  it("clamps ratios", () => {
    expect(clampRatio(0)).toBe(0.1)
    expect(clampRatio(1)).toBe(0.9)
    const { layout } = threePanes()
    const resized = resize(layout, layout.id, 0.95)
    expect(resized.kind === "split" && resized.ratio).toBe(0.9)
  })

  it("finds geometric neighbors across nested splits and none at an edge", () => {
    const { layout, a, b, c } = threePanes()
    expect(neighbor(layout, a, "left")).toBeNull()
    expect(neighbor(layout, a, "right")).toBe(b)
    expect(neighbor(layout, c, "left")).toBe(a)
    expect(neighbor(layout, b, "down")).toBe(c)
    expect(neighbor(layout, c, "up")).toBe(b)
    expect(neighbor(layout, b, "right")).toBeNull()
  })

  it("prunes every pane of a gone session", () => {
    const { layout, a } = threePanes()
    const withDuplicate = replace(layout, a, "c")
    const pruned = prune(withDuplicate, new Set(["b"]))
    expect(pruned && panes(pruned).map((pane) => pane.session)).toEqual(["b"])
    expect(prune(layout, new Set())).toBeNull()
  })

  it("keeps pane ids stable on replace", () => {
    const { layout, b } = threePanes()
    const replaced: Layout = replace(layout, b, "z")
    expect(panes(replaced).find((pane) => pane.id === b)?.session).toBe("z")
    expect(panes(replaced).map((pane) => pane.id)).toEqual(panes(layout).map((pane) => pane.id))
  })
})
