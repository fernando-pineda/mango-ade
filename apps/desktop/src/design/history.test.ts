import { describe, expect, it } from "vitest"

import { History } from "./history"
import type { NodeOp } from "./types"

const move = (x: number): NodeOp => ({ op: "update", id: "a", set: { x } })

describe("undo history", () => {
  it("undoes and redoes whole transactions in order", () => {
    const history = new History()
    history.push({ page: 1, ops: [move(10)], inverse: [move(0)], key: null, at: 0 })
    history.push({ page: 1, ops: [move(20)], inverse: [move(10)], key: null, at: 5000 })
    expect(history.undo()?.inverse).toEqual([move(10)])
    expect(history.undo()?.inverse).toEqual([move(0)])
    expect(history.canUndo).toBe(false)
    expect(history.redo()?.ops).toEqual([move(10)])
    history.push({ page: 1, ops: [move(99)], inverse: [move(10)], key: null, at: 9000 })
    expect(history.canRedo).toBe(false)
  })

  it("coalesces repeated keyed steps on one page into one undo entry", () => {
    const history = new History()
    history.push({ page: 1, ops: [move(1)], inverse: [move(0)], key: "nudge", at: 0 })
    history.push({ page: 1, ops: [move(2)], inverse: [move(1)], key: "nudge", at: 300 })
    history.push({ page: 1, ops: [move(3)], inverse: [move(2)], key: "nudge", at: 600 })
    const entry = history.undo()
    expect(entry?.ops).toEqual([move(1), move(2), move(3)])
    expect(entry?.inverse).toEqual([move(2), move(1), move(0)])
    expect(history.canUndo).toBe(false)
    history.push({ page: 1, ops: [move(1)], inverse: [move(0)], key: "nudge", at: 0 })
    history.push({ page: 2, ops: [move(2)], inverse: [move(1)], key: "nudge", at: 100 })
    history.push({ page: 2, ops: [move(3)], inverse: [move(2)], key: "nudge", at: 2000 })
    history.forgetPage(2)
    expect(history.undo()?.page).toBe(1)
  })
})
