import { describe, expect, it } from "vitest"

import vectors from "../../../../crates/mango-design/fixtures/ops.json"

import { applyOps, DesignOpError, mergePatch } from "./ops"
import type { DesignNode, NodeOp } from "./types"

type Vector = { name: string; nodes: DesignNode[]; ops: NodeOp[]; expected?: DesignNode[] }

function node(id: string, parent: string | null, extra: Partial<DesignNode> = {}): DesignNode {
  return {
    id,
    parent,
    name: id,
    kind: parent === null ? "frame" : "rect",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    visible: true,
    locked: false,
    style: { fill: null, stroke: null, radius: 0, opacity: 1 },
    frame: parent === null ? { breakpoint: "desktop", clip: true } : null,
    layout: null,
    text: null,
    code: null,
    component: null,
    asset: null,
    ...extra,
  }
}

describe("node ops", () => {
  it.each(vectors as Vector[])("matches the daemon golden vector: $name", (vector) => {
    if (vector.expected === undefined) {
      expect(() => applyOps(vector.nodes, vector.ops)).toThrow(DesignOpError)
      return
    }
    expect(applyOps(vector.nodes, vector.ops).nodes).toEqual(vector.expected)
  })

  it("undoes any batch exactly with its inverse", () => {
    const start = [node("a", null), node("r1", "a"), node("r2", "a", { style: { fill: "#000000", stroke: null, radius: 4, opacity: 1 } }), node("b", null, { x: 2000 }), node("g", "b", { kind: "group" }), node("t", "g")]
    const ops: NodeOp[] = [
      { op: "update", id: "r2", set: { x: 40, style: { fill: null, radius: 12 } } },
      { op: "move", id: "r1", parent: "g", index: 0 },
      { op: "insert", node: node("new", "a"), index: 0 },
      { op: "delete", id: "b" },
      { op: "update", id: "a", set: { name: "Renamed", layout: { direction: "row", gap: 8, padding: [0, 0, 0, 0], align: "start", justify: "start", wrap: false } } },
    ]
    const forward = applyOps(start, ops)
    expect(forward.nodes.map((item) => item.id)).toEqual(["a", "new", "r2"])
    const back = applyOps(forward.nodes, forward.inverse)
    expect(back.nodes).toEqual(start)
    expect(applyOps(back.nodes, ops).nodes).toEqual(forward.nodes)
  })

  it("undoes nested optional fields that did not exist before", () => {
    const start = [node("a", null), node("r", "a")]
    const ops: NodeOp[] = [{ op: "update", id: "r", set: { style: { corners: [1, 2, 3, 4], shadows: [{ x: 0, y: 2, blur: 4, spread: 0, color: "#000000", inset: false }] }, bindings: { radius: "md" } } }]
    const forward = applyOps(start, ops)
    const back = applyOps(forward.nodes, forward.inverse).nodes[1] as DesignNode
    expect(back.style.corners ?? null).toBeNull()
    expect(back.style.shadows ?? null).toBeNull()
    expect(back.bindings ?? null).toBeNull()
    expect(back.style.fill).toBeNull()
  })

  it("keeps untouched nodes by reference so unchanged layers do not re-render", () => {
    const start = [node("a", null), node("r", "a"), node("s", "a")]
    const { nodes } = applyOps(start, [{ op: "update", id: "r", set: { x: 5 } }])
    expect(nodes[0]).toBe(start[0])
    expect(nodes[2]).toBe(start[2])
    expect(nodes[1]).not.toBe(start[1])
  })

  it("merges patches like RFC 7386 with null clearing a field", () => {
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 } }, { b: { c: null, e: 4 }, f: 5 })).toEqual({ a: 1, b: { c: null, d: 3, e: 4 }, f: 5 })
  })
})
