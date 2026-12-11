import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ipc")>()),
  mutateNodes: vi.fn(),
  getPages: vi.fn(),
  getProject: vi.fn(),
  listProjects: vi.fn(),
  listLibrary: vi.fn(() => Promise.resolve([])),
  listAssets: vi.fn(() => Promise.resolve([])),
  listVersions: vi.fn(() => Promise.resolve([])),
}))

import * as ipc from "./ipc"
import { commit, designStore, handleEvent, origin, redo, setPlace, undo, type DesignState } from "./store"
import { agentEditStore, repoSignal } from "./signals"
import { DEFAULT_TOKENS } from "./tokens"
import { indexNodes } from "./tree"
import type { DesignNode, PageSummary } from "./types"

const mutate = vi.mocked(ipc.mutateNodes)
const getPages = vi.mocked(ipc.getPages)

function node(id: string, parent: string | null, x = 0): DesignNode {
  return { id, parent, name: id, kind: parent === null ? "frame" : "rect", x, y: 0, width: 10, height: 10, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: parent === null ? { breakpoint: "desktop", clip: true } : null, layout: null, text: null, code: null, component: null, asset: null }
}

function summary(revision: number, nodeCount = 2): PageSummary {
  return { id: 7, name: "Page", position: 0, revision, nodeCount, bounds: { x: 0, y: 0, width: 10, height: 10 }, updatedAtMs: 0 }
}

function seed(nodes: DesignNode[], revision: number) {
  const state: DesignState = {
    place: "local",
    projects: [],
    project: { id: 3, name: "P", description: "", settings: { breakpoint: "desktop", theme: "light", repo: null, tokens: DEFAULT_TOKENS, designSystem: null, skills: { enabled: [], custom: [] } }, settingsRaw: "{}", pageCount: 1, createdAtMs: 0, updatedAtMs: 0 },
    pages: [summary(revision)],
    cache: new Map([[7, { revision, nodes, index: indexNodes(nodes) }]]),
    activePage: 7,
    selection: [],
    tool: "select",
    editing: null,
    library: [],
    assets: [],
    versions: [],
    error: null,
    canUndo: false,
    canRedo: false,
  }
  designStore.set(state)
}

const xOf = (id: string) => designStore.get().cache.get(7)?.index.byId.get(id)?.x
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  mutate.mockReset()
  getPages.mockReset()
  setPlace(null)
})

describe("design store", () => {
  it("applies an edit at once, sends it with this client's origin and undoes it with the inverse", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    mutate.mockResolvedValue(summary(5))
    expect(commit(7, [{ op: "update", id: "r", set: { x: 50 } }])).toBe(true)
    expect(xOf("r")).toBe(50)
    await flush()
    expect(mutate).toHaveBeenCalledWith("local", 3, 7, origin, [{ op: "update", id: "r", set: { x: 50 } }])
    await flush()
    expect(designStore.get().cache.get(7)?.revision).toBe(5)
    expect(designStore.get().canUndo).toBe(true)
    mutate.mockResolvedValue(summary(6))
    undo()
    expect(xOf("r")).toBe(5)
    await flush()
    expect(mutate).toHaveBeenLastCalledWith("local", 3, 7, origin, [{ op: "update", id: "r", set: { x: 5 } }])
    redo()
    expect(xOf("r")).toBe(50)
  })

  it("applies another client's change when it follows the cached revision and ignores its own echo", () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    handleEvent({ nodes_changed: { project: 3, page: summary(5), origin: "agent", ops: JSON.stringify([{ op: "update", id: "r", set: { x: 77 } }]) } })
    expect(xOf("r")).toBe(77)
    expect(designStore.get().cache.get(7)?.revision).toBe(5)
    expect(agentEditStore.get()).toMatchObject({ page: 7, ids: ["r"] })
    handleEvent({ nodes_changed: { project: 3, page: summary(6), origin, ops: JSON.stringify([{ op: "update", id: "r", set: { x: 1 } }]) } })
    expect(xOf("r")).toBe(77)
  })

  it("bumps the repo signal only for the open project", () => {
    seed([node("f", null)], 4)
    const before = repoSignal.get()
    handleEvent({ repo_changed: 99 })
    expect(repoSignal.get()).toBe(before)
    handleEvent({ repo_changed: 3 })
    expect(repoSignal.get()).toBe(before + 1)
  })

  it("refetches instead of rendering a remote node the daemon sent incomplete", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    getPages.mockResolvedValue([{ summary: summary(5, 3), nodes: [node("f", null), node("r", "f", 5), node("t", "f", 1)] }])
    handleEvent({ nodes_changed: { project: 3, page: summary(5, 3), origin: "agent", ops: JSON.stringify([{ op: "insert", node: { id: "t", parent: "f", name: "t", kind: "text", x: 1, y: 0, width: 10, height: 10, style: { fill: "#000" } } }]) } })
    expect(designStore.get().cache.get(7)?.index.byId.has("t")).toBe(false)
    await flush()
    expect(getPages).toHaveBeenCalledWith("local", 3, [7])
    expect(designStore.get().cache.get(7)?.index.byId.get("t")?.style.stroke).toBeNull()
  })

  it("sends a page's edits one at a time in the order they were made", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    const order: unknown[] = []
    const gates: (() => void)[] = []
    mutate.mockImplementation((_place, _project, _page, _origin, ops) => {
      order.push((ops[0] as unknown as { set: { x: number } }).set.x)
      return new Promise((resolve) => gates.push(() => { resolve(summary(4 + order.length)) }))
    })
    commit(7, [{ op: "update", id: "r", set: { x: 1 } }])
    commit(7, [{ op: "update", id: "r", set: { x: 2 } }])
    commit(7, [{ op: "update", id: "r", set: { x: 3 } }])
    await flush()
    expect(order).toEqual([1])
    gates.shift()?.()
    await flush()
    expect(order).toEqual([1, 2])
    gates.shift()?.()
    await flush()
    gates.shift()?.()
    await flush()
    expect(order).toEqual([1, 2, 3])
    expect(xOf("r")).toBe(3)
  })

  it("drops a refetch that raced with a local edit and fetches again afterwards", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    let release: () => void = () => undefined
    getPages.mockImplementationOnce(() => new Promise((resolve) => { release = () => { resolve([{ summary: summary(5), nodes: [node("f", null), node("r", "f", 5)] }]) } }))
    handleEvent({ nodes_changed: { project: 3, page: summary(5), origin: "agent", ops: null } })
    await flush()
    let finish: () => void = () => undefined
    mutate.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve(summary(6)) } }))
    getPages.mockResolvedValue([{ summary: summary(6), nodes: [node("f", null), node("r", "f", 40)] }])
    commit(7, [{ op: "update", id: "r", set: { x: 40 } }])
    await flush()
    release()
    await flush()
    expect(xOf("r")).toBe(40)
    finish()
    await flush()
    await flush()
    expect(getPages).toHaveBeenCalledTimes(2)
    expect(designStore.get().cache.get(7)?.revision).toBe(6)
  })

  it("refetches the page when a remote change skips a revision or carries no ops", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    getPages.mockResolvedValue([{ summary: summary(9, 3), nodes: [node("f", null), node("r", "f", 5), node("s", "f", 9)] }])
    handleEvent({ nodes_changed: { project: 3, page: summary(9, 3), origin: "agent", ops: null } })
    await flush()
    expect(getPages).toHaveBeenCalledWith("local", 3, [7])
    expect(designStore.get().cache.get(7)?.nodes).toHaveLength(3)
    expect(designStore.get().cache.get(7)?.revision).toBe(9)
  })

  it("reverts to the daemon's copy when an edit is refused", async () => {
    seed([node("f", null), node("r", "f", 5)], 4)
    mutate.mockRejectedValue(new Error("node r: width must be between 0 and 100000"))
    getPages.mockResolvedValue([{ summary: summary(4), nodes: [node("f", null), node("r", "f", 5)] }])
    commit(7, [{ op: "update", id: "r", set: { x: 60 } }])
    expect(xOf("r")).toBe(60)
    await flush()
    await flush()
    expect(xOf("r")).toBe(5)
    expect(designStore.get().error).toContain("width")
  })

  it("drops a deleted page and keeps the order other clients set", () => {
    seed([node("f", null)], 1)
    handleEvent({ page_changed: { project: 3, page: { ...summary(1), id: 8, name: "Two", position: 1 } } })
    handleEvent({ pages_reordered: { project: 3, order: [8, 7] } })
    expect(designStore.get().pages.map((page) => page.id)).toEqual([8, 7])
    handleEvent({ page_deleted: { project: 3, page: 7 } })
    expect(designStore.get().pages.map((page) => page.id)).toEqual([8])
    expect(designStore.get().activePage).toBe(8)
  })
})
