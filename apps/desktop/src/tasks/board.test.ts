import { describe, expect, it } from "vitest"

import { agentCounts, applyMove, boardColumns, boardKey, liveWorker, moveIndex, specOf, taskPatch, workerLabel } from "./board"
import { session, workTask } from "./fixtures"

const tasks = [
  workTask(1, { position: 1, botId: 1, title: "Write the plan" }),
  workTask(2, { position: 0, botId: 2, description: "Kanban columns" }),
  workTask(3, { status: "review", position: 0, botId: 1, workerSessionId: 9, workerName: "builder" }),
  workTask(4, { status: "done", position: 0 }),
]

describe("board key", () => {
  it("changes with the place, agent and search", () => {
    const keys = [
      boardKey("host", { agent: "all", query: "" }),
      boardKey("local", { agent: "all", query: "" }),
      boardKey("host", { agent: 1, query: "" }),
      boardKey("host", { agent: "all", query: "release" }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(boardKey("host", { agent: "all", query: "" })).toBe(keys[0])
  })

  it("drops below a paged column's last rendered card before its first hidden task", () => {
    const column = Array.from({ length: 30 }, (_, index) => workTask(index + 1, { status: "done" }))
    expect(moveIndex([...column, workTask(99)], 99, "done", 21)).toBe(20)
  })
})

describe("board columns", () => {
  it("groups tasks by status in position order", () => {
    const columns = boardColumns(tasks, { agent: "all", query: "" })
    expect(columns.backlog.map((task) => task.id)).toEqual([2, 1])
    expect(columns.in_progress).toEqual([])
    expect(columns.review.map((task) => task.id)).toEqual([3])
    expect(columns.done.map((task) => task.id)).toEqual([4])
  })

  it("filters by agent, by no agent and by text in title, description or worker", () => {
    expect(Object.values(boardColumns(tasks, { agent: 1, query: "" })).flat().map((task) => task.id)).toEqual([1, 3])
    expect(Object.values(boardColumns(tasks, { agent: "unassigned", query: "" })).flat().map((task) => task.id)).toEqual([4])
    expect(Object.values(boardColumns(tasks, { agent: "all", query: "kanban" })).flat().map((task) => task.id)).toEqual([2])
    expect(Object.values(boardColumns(tasks, { agent: "all", query: "BUILDER" })).flat().map((task) => task.id)).toEqual([3])
  })

  it("counts tasks per agent, with null for tasks without one", () => {
    const counts = agentCounts(tasks)
    expect(counts.get(1)).toBe(2)
    expect(counts.get(2)).toBe(1)
    expect(counts.get(null)).toBe(1)
  })
})

describe("moves", () => {
  it("turns a drop before a card into the daemon's column index without the moved task", () => {
    expect(moveIndex(tasks, 1, "backlog", 2)).toBe(0)
    expect(moveIndex(tasks, 2, "backlog", null)).toBe(1)
    expect(moveIndex(tasks, 1, "review", 3)).toBe(0)
    expect(moveIndex(tasks, 1, "review", null)).toBe(1)
    expect(moveIndex(tasks, 1, "review", 99)).toBe(1)
  })

  it("applies a move locally and renumbers the target column", () => {
    const moved = applyMove(tasks, 1, "review", 0)
    const review = boardColumns(moved, { agent: "all", query: "" }).review
    expect(review.map((task) => [task.id, task.position])).toEqual([
      [1, 0],
      [3, 1],
    ])
    expect(moved.find((task) => task.id === 2)?.position).toBe(0)
    expect(applyMove(tasks, 99, "done", 0)).toEqual(tasks)
  })
})

describe("workers and edits", () => {
  it("resolves the live worker session and falls back to the stored name once it ends", () => {
    const live = session(9, "builder (live)")
    const sessions = new Map([[live.key, live]])
    const reviewed = tasks[2] ?? workTask(0)
    expect(liveWorker("host", reviewed, sessions)).toBe(live)
    expect(workerLabel(reviewed, live)).toBe("builder (live)")
    expect(liveWorker("local", reviewed, sessions)).toBeNull()
    expect(workerLabel(reviewed, null)).toBe("builder")
    expect(workerLabel(workTask(5, { workerSessionId: 12 }), null)).toBe("Session 12")
    expect(workerLabel(workTask(6), null)).toBeNull()
  })

  it("sends only the fields the owner changed", () => {
    const task = tasks[2] ?? workTask(0)
    expect(taskPatch(task, specOf(task))).toEqual({})
    expect(taskPatch(task, { ...specOf(task), title: "Ship", workerSessionId: null })).toEqual({ title: "Ship", workerSessionId: null })
  })
})
