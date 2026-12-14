import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  listWorkTasks: vi.fn(),
  createWorkTask: vi.fn(),
  updateWorkTask: vi.fn(),
  moveWorkTask: vi.fn(),
  deleteWorkTask: vi.fn(),
}))

import { workTask } from "./fixtures"
import { createWorkTask, deleteWorkTask, listWorkTasks, moveWorkTask, updateWorkTask } from "./ipc"
import { createTask, moveTask, placeTasks, refreshTasks, removeTask, tasksStore, updateTask } from "./store"

const ids = (status: string) =>
  placeTasks("host")
    .tasks.filter((task) => task.status === status)
    .sort((a, b) => a.position - b.position)
    .map((task) => task.id)

beforeEach(async () => {
  vi.mocked(listWorkTasks).mockReset()
  vi.mocked(moveWorkTask).mockReset()
  tasksStore.set(new Map())
  vi.mocked(listWorkTasks).mockResolvedValue([workTask(1, { position: 0 }), workTask(2, { position: 1 })])
  await refreshTasks("host")
})

describe("tasks store", () => {
  it("loads a place's tasks", () => {
    expect(placeTasks("host")).toMatchObject({ loaded: true, error: null })
    expect(ids("backlog")).toEqual([1, 2])
  })

  it("moves a card at once and ignores a poll that lands mid-move", async () => {
    let finish: (value: never) => void = () => {}
    vi.mocked(moveWorkTask).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const moving = moveTask("host", 2, "review", 0)
    expect(ids("review")).toEqual([2])
    vi.mocked(listWorkTasks).mockResolvedValue([workTask(1, { position: 0 }), workTask(2, { position: 1 })])
    await refreshTasks("host")
    expect(ids("review")).toEqual([2])
    vi.mocked(listWorkTasks).mockResolvedValue([workTask(1, { position: 0 }), workTask(2, { status: "review", position: 0 })])
    finish(undefined as never)
    await moving
    expect(vi.mocked(moveWorkTask)).toHaveBeenCalledWith("host", 2, "review", 0)
    expect(ids("review")).toEqual([2])
  })

  it("keeps a refused move's error after the board reloads", async () => {
    vi.mocked(moveWorkTask).mockRejectedValue("task 1 is not yours")
    await moveTask("host", 1, "done", 0)
    expect(ids("backlog")).toEqual([1, 2])
    expect(placeTasks("host")).toMatchObject({ error: null, actionError: "task 1 is not yours" })
  })

  it("puts the card back when the daemon can neither move nor list", async () => {
    vi.mocked(moveWorkTask).mockRejectedValue("Update the daemon on host to use the Tasks board.")
    vi.mocked(listWorkTasks).mockRejectedValue("Update the daemon on host to use the Tasks board.")
    await moveTask("host", 1, "done", 0)
    expect(ids("backlog")).toEqual([1, 2])
    expect(placeTasks("host").actionError).toContain("Update the daemon")
  })

  it("ignores a poll that started before a create finished", async () => {
    let created: (task: ReturnType<typeof workTask>) => void = () => {}
    vi.mocked(createWorkTask).mockReturnValue(new Promise((resolve) => (created = resolve)))
    let listed: (tasks: ReturnType<typeof workTask>[]) => void = () => {}
    vi.mocked(listWorkTasks).mockReturnValue(new Promise((resolve) => (listed = resolve)))
    const creating = createTask("host", { title: "New", description: "", status: "backlog", priority: "low", botId: null, workerSessionId: null, workerName: null })
    const polling = refreshTasks("host")
    created(workTask(3, { title: "New", position: 2 }))
    await creating
    listed([workTask(1, { position: 0 }), workTask(2, { position: 1 })])
    expect(await polling).toBe(true)
    expect(ids("backlog")).toEqual([1, 2, 3])
  })

  it("keeps two machines' tasks with the same id apart and routes each mutation to its own machine", async () => {
    vi.mocked(listWorkTasks).mockImplementation((place) =>
      Promise.resolve(place === "host" ? [workTask(1, { position: 0 }), workTask(2, { position: 1 })] : [workTask(1, { title: "On the mac", position: 0 })]),
    )
    await Promise.all([refreshTasks("host"), refreshTasks("local")])
    expect(placeTasks("local").tasks.map((task) => task.title)).toEqual(["On the mac"])
    expect(placeTasks("host").tasks.map((task) => task.id)).toEqual([1, 2])
    vi.mocked(moveWorkTask).mockResolvedValue(workTask(1, { status: "done" }))
    await moveTask("local", 1, "done", 0)
    expect(vi.mocked(moveWorkTask)).toHaveBeenCalledWith("local", 1, "done", 0)
    expect(placeTasks("host").tasks.map((task) => task.status)).toEqual(["backlog", "backlog"])
    vi.mocked(deleteWorkTask).mockResolvedValue()
    await removeTask("local", 1)
    expect(vi.mocked(deleteWorkTask)).toHaveBeenCalledWith("local", 1)
    expect(placeTasks("local").tasks).toEqual([])
    expect(placeTasks("host").tasks.map((task) => task.id)).toEqual([1, 2])
  })

  it("replaces an updated task and drops a deleted one", async () => {
    vi.mocked(updateWorkTask).mockResolvedValue(workTask(1, { title: "Renamed", position: 0 }))
    await updateTask("host", 1, { title: "Renamed" })
    expect(placeTasks("host").tasks.find((task) => task.id === 1)?.title).toBe("Renamed")
    vi.mocked(deleteWorkTask).mockResolvedValue()
    await removeTask("host", 2)
    expect(ids("backlog")).toEqual([1])
  })
})
