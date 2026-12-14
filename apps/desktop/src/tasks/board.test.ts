import { describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

import {
  activeFilter,
  agentCounts,
  applyMove,
  boardColumns,
  boardKey,
  columnIndex,
  connectedPlaces,
  firstFailure,
  liveWorker,
  moveIndex,
  newTaskPlace,
  ownerOf,
  placeAgents,
  placeEntries,
  sortScheduled,
  specOf,
  taskPatch,
  workerLabel,
} from "./board"
import { listedBot, placedAgent, placedScheduled, placedTask, session, workTask } from "./fixtures"

const vps = (id: number, patch: Parameters<typeof workTask>[1] = {}) => placedTask("host", "vps", id, patch)
const mac = (id: number, patch: Parameters<typeof workTask>[1] = {}) => placedTask("local", "mac", id, patch)

const tasks = [
  vps(1, { position: 1, botId: 1, title: "Write the plan" }),
  vps(2, { position: 0, botId: 2, description: "Kanban columns" }),
  vps(3, { status: "review", position: 0, botId: 1, workerSessionId: 9, workerName: "builder" }),
  vps(4, { status: "done", position: 0 }),
  mac(1, { position: 0, botId: 1, title: "Plan on the mac" }),
  mac(5, { status: "review", position: 1, botId: 2 }),
]

const all = { agent: "all", query: "" } as const

const ids = (columns: ReturnType<typeof boardColumns>) => Object.values(columns).flat().map((entry) => entry.key)

const snapshot = (place: string, label: string, kind: "connected" | "lost" = "connected") =>
  ({ place, label, status: { kind, daemonVersion: "1.0.0", display: false } }) as PlaceSnapshot

describe("board key", () => {
  it("changes with the agent and search", () => {
    const keys = [
      boardKey(all),
      boardKey({ agent: "host:1", query: "" }),
      boardKey({ agent: "local:1", query: "" }),
      boardKey({ agent: "all", query: "release" }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(boardKey(all)).toBe(keys[0])
  })
})

describe("placed entries", () => {
  const places = [snapshot("host", "vps"), snapshot("local", "mac"), snapshot("away", "nas", "lost")]

  it("keeps only connected machines", () => {
    expect(connectedPlaces(places).map((place) => place.place)).toEqual(["host", "local"])
  })

  it("keys agents and tasks by machine so equal numeric ids never collide", () => {
    const agents = placeAgents(
      connectedPlaces(places),
      new Map([
        ["host", { bots: [listedBot(1, "Lead")], providers: [], error: null, providersError: null }],
        ["local", { bots: [listedBot(1, "Scout")], providers: [], error: null, providersError: null }],
      ]),
    )
    expect(agents.map((agent) => [agent.key, agent.placeLabel, agent.listed.bot.spec.name])).toEqual([
      ["host:1", "vps", "Lead"],
      ["local:1", "mac", "Scout"],
    ])
    const entries = placeEntries(
      connectedPlaces(places),
      new Map([
        ["host", { tasks: [workTask(1)] }],
        ["local", { tasks: [workTask(1)] }],
        ["away", { tasks: [workTask(1)] }],
      ]),
    )
    expect(entries.map((entry) => [entry.key, entry.placeLabel])).toEqual([
      ["host:1", "vps"],
      ["local:1", "mac"],
    ])
  })

  it("opens a new task on the filtered agent's machine, else the first connected one", () => {
    const agents = [placedAgent("host", "vps", 1, "Lead"), placedAgent("local", "mac", 1, "Scout")]
    const connected = connectedPlaces(places)
    expect(newTaskPlace(connected, agents, "local:1")).toBe("local")
    expect(newTaskPlace(connected, agents, "host:1")).toBe("host")
    expect(newTaskPlace(connected, agents, "all")).toBe("host")
    expect(newTaskPlace(connected, agents, "unassigned")).toBe("host")
    expect(newTaskPlace([], [], "all")).toBeNull()
  })

  it("reports the first machine that failed with its label", () => {
    const byPlace = new Map([
      ["host", { error: null }],
      ["local", { error: "offline" }],
    ])
    expect(firstFailure(connectedPlaces(places), byPlace, (state) => state.error)).toBe("mac: offline")
    expect(firstFailure(connectedPlaces(places), new Map(), (state: { error: string | null }) => state.error)).toBeNull()
  })
})

describe("active filter", () => {
  const agents = [placedAgent("host", "vps", 1, "Lead")]

  it("keeps a filter that names a listed agent, no agent or every agent", () => {
    for (const agent of ["host:1", "unassigned", "all"]) {
      const filter = { agent, query: "plan" }
      expect(activeFilter(filter, agents)).toBe(filter)
    }
  })

  it("falls back to every agent when the filtered agent's machine is gone", () => {
    expect(activeFilter({ agent: "mac:1", query: "plan" }, agents)).toEqual({ agent: "all", query: "plan" })
  })
})

describe("board columns", () => {
  it("groups every machine's tasks by status in position order", () => {
    const columns = boardColumns(tasks, all)
    expect(columns.backlog.map((entry) => entry.key)).toEqual(["host:2", "local:1", "host:1"])
    expect(columns.in_progress).toEqual([])
    expect(columns.review.map((entry) => entry.key)).toEqual(["host:3", "local:5"])
    expect(columns.done.map((entry) => entry.key)).toEqual(["host:4"])
  })

  it("filters one machine's agent without catching the same numeric id elsewhere", () => {
    expect(ids(boardColumns(tasks, { agent: "host:1", query: "" }))).toEqual(["host:1", "host:3"])
    expect(ids(boardColumns(tasks, { agent: "local:1", query: "" }))).toEqual(["local:1"])
    expect(ids(boardColumns(tasks, { agent: "local:2", query: "" }))).toEqual(["local:5"])
  })

  it("filters by no agent and by text in title, description, worker or machine", () => {
    expect(ids(boardColumns(tasks, { agent: "unassigned", query: "" }))).toEqual(["host:4"])
    expect(ids(boardColumns(tasks, { agent: "all", query: "kanban" }))).toEqual(["host:2"])
    expect(ids(boardColumns(tasks, { agent: "all", query: "BUILDER" }))).toEqual(["host:3"])
    expect(ids(boardColumns(tasks, { agent: "all", query: "mac" }))).toEqual(["local:1", "local:5"])
  })

  it("counts tasks per machine's agent, with null for tasks without one", () => {
    const counts = agentCounts(tasks)
    expect(counts.get("host:1")).toBe(2)
    expect(counts.get("local:1")).toBe(1)
    expect(counts.get("host:2")).toBe(1)
    expect(counts.get("local:2")).toBe(1)
    expect(counts.get(null)).toBe(1)
  })

  it("resolves an owner on the task's own machine", () => {
    const agents = [placedAgent("host", "vps", 1, "Lead"), placedAgent("local", "mac", 1, "Scout")]
    expect(ownerOf(vps(7, { botId: 1 }), agents)?.listed.bot.spec.name).toBe("Lead")
    expect(ownerOf(mac(7, { botId: 1 }), agents)?.listed.bot.spec.name).toBe("Scout")
    expect(ownerOf(mac(7, { botId: 2 }), agents)).toBeNull()
    expect(ownerOf(mac(7), agents)).toBeNull()
  })
})

describe("moves", () => {
  const entry = (place: "host" | "local", id: number) => tasks.find((candidate) => candidate.key === `${place}:${String(id)}`) ?? vps(0)

  it("turns a drop before a card into the moving machine's column index", () => {
    expect(moveIndex(tasks, entry("host", 1), "backlog", "host:2")).toBe(0)
    expect(moveIndex(tasks, entry("host", 1), "backlog", "local:1")).toBe(1)
    expect(moveIndex(tasks, entry("local", 1), "backlog", "host:1")).toBe(0)
    expect(moveIndex(tasks, entry("local", 1), "backlog", null)).toBe(0)
    expect(moveIndex(tasks, entry("host", 2), "backlog", null)).toBe(1)
  })

  it("counts only the moving machine's cards ahead of the drop in another column", () => {
    expect(moveIndex(tasks, entry("host", 1), "review", "host:3")).toBe(0)
    expect(moveIndex(tasks, entry("host", 1), "review", "local:5")).toBe(1)
    expect(moveIndex(tasks, entry("host", 1), "review", null)).toBe(1)
    expect(moveIndex(tasks, entry("local", 1), "review", "host:3")).toBe(0)
    expect(moveIndex(tasks, entry("local", 1), "review", null)).toBe(1)
    expect(moveIndex(tasks, entry("host", 1), "review", "host:99")).toBe(1)
  })

  it("finds a card's index among its own machine's column", () => {
    expect(columnIndex(tasks, entry("host", 1))).toBe(1)
    expect(columnIndex(tasks, entry("local", 1))).toBe(0)
    expect(columnIndex(tasks, entry("local", 5))).toBe(0)
  })

  it("applies a move locally and renumbers the target column", () => {
    const raw = tasks.filter((candidate) => candidate.place === "host").map((candidate) => candidate.task)
    const moved = applyMove(raw, 1, "review", 0)
    const review = moved.filter((task) => task.status === "review").sort((a, b) => a.position - b.position)
    expect(review.map((task) => [task.id, task.position])).toEqual([
      [1, 0],
      [3, 1],
    ])
    expect(moved.find((task) => task.id === 2)?.position).toBe(0)
    expect(applyMove(raw, 99, "done", 0)).toEqual(raw)
  })
})

describe("scheduled order", () => {
  it("sorts by agent order, then machine, then id", () => {
    const agents = [placedAgent("host", "vps", 2, "Scout"), placedAgent("local", "mac", 2, "Scout"), placedAgent("host", "vps", 1, "Lead")]
    const task = (id: number, botId: number) => ({
      id,
      botId,
      name: `T${String(id)}`,
      prompt: "p",
      schedule: { kind: "manual" as const },
      enabled: true,
      lastRunMs: null,
      nextRunMs: null,
      lastStatus: "idle" as const,
      lastOutput: null,
    })
    const sorted = sortScheduled(
      [placedScheduled("host", "vps", task(3, 1)), placedScheduled("local", "mac", task(1, 2)), placedScheduled("host", "vps", task(2, 2))],
      agents,
    )
    expect(sorted.map((entry) => entry.key)).toEqual(["host:2", "local:1", "host:3"])
  })
})

describe("workers and edits", () => {
  it("resolves the live worker session on the task's machine and falls back to the stored name once it ends", () => {
    const live = session(9, "builder (live)")
    const sessions = new Map([[live.key, live]])
    const reviewed = vps(3, { workerSessionId: 9, workerName: "builder" }).task
    expect(liveWorker("host", reviewed, sessions)).toBe(live)
    expect(workerLabel(reviewed, live)).toBe("builder (live)")
    expect(liveWorker("local", reviewed, sessions)).toBeNull()
    expect(workerLabel(reviewed, null)).toBe("builder")
    expect(workerLabel(workTask(5, { workerSessionId: 12 }), null)).toBe("Session 12")
    expect(workerLabel(workTask(6), null)).toBeNull()
  })

  it("sends only the fields the owner changed", () => {
    const task = workTask(3, { status: "review", botId: 1, workerSessionId: 9, workerName: "builder" })
    expect(taskPatch(task, specOf(task))).toEqual({})
    expect(taskPatch(task, { ...specOf(task), title: "Ship", workerSessionId: null })).toEqual({ title: "Ship", workerSessionId: null })
  })
})
