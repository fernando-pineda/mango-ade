// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

vi.mock("@/bots/scheduled-tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/bots/scheduled-tasks")>()),
  botRunTask: vi.fn(),
  botDeleteTask: vi.fn(),
  botUpdateTask: vi.fn(),
}))

vi.mock("./ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ipc")>()),
  createWorkTask: vi.fn(),
  listWorkTasks: vi.fn(),
}))

import { botDeleteTask, botRunTask, botUpdateTask, type ScheduledTask } from "@/bots/scheduled-tasks"
import type { PlaceSnapshot } from "@/lib/ipc"

import { placeAgents } from "./board"
import { listedBot, placedScheduled, workTask } from "./fixtures"
import { createWorkTask, listWorkTasks } from "./ipc"
import { scheduledStore, useScheduledRefresh } from "./scheduled"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { tasksStore, useTasksRefresh } from "./store"
import { TaskForm } from "./task-dialog"

const snapshot = (place: string, label: string) =>
  ({ place, label, status: { kind: "connected", daemonVersion: "1.0.0", display: false } }) as PlaceSnapshot

const host = snapshot("host", "vps")
const mac = snapshot("mac", "mac")
const bots = new Map([
  ["host", { bots: [listedBot(1, "Lead")], providers: [], error: null, providersError: null }],
  ["mac", { bots: [listedBot(1, "Rover")], providers: [], error: null, providersError: null }],
])
const agents = placeAgents([host, mac], bots)

const scheduled = (id: number, botId: number, name: string): ScheduledTask => ({
  id,
  botId,
  name,
  prompt: "Summarize",
  schedule: { kind: "manual" },
  enabled: true,
  lastRunMs: null,
  nextRunMs: null,
  lastStatus: "idle",
  lastOutput: null,
})

let container: HTMLElement
let root: Root

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("IntersectionObserver", Observer)
  vi.stubGlobal("ResizeObserver", Observer)
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  scheduledStore.set(
    new Map([
      ["host", { tasks: [scheduled(5, 1, "Digest")], error: null, loaded: true }],
      ["mac", { tasks: [scheduled(5, 1, "Backup")], error: null, loaded: true }],
    ]),
  )
  tasksStore.set(new Map())
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const click = async (element: Element | null) => {
  if (element === null) throw new Error("missing element")
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await Promise.resolve()
  })
}

const edited = (input: HTMLInputElement, value: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const submitted = () => {
  act(() => {
    container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

const titleInput = () => {
  const input = container.querySelector<HTMLInputElement>('input[name="title"]')
  if (input === null) throw new Error("missing title")
  return input
}

const byLabel = (label: string) => container.querySelector(`[aria-label="${label}"]`)

describe("scheduled tasks across machines", () => {
  const entries = [placedScheduled("host", "vps", scheduled(5, 1, "Digest")), placedScheduled("mac", "mac", scheduled(5, 1, "Backup"))]

  const render = () => {
    act(() => {
      root.render(<ScheduledTasksPanel agents={agents} error={null} tasks={entries} />)
    })
  }

  it("runs, toggles and deletes each task on its own machine even when ids and agents collide", async () => {
    vi.mocked(botRunTask).mockImplementation((place) => Promise.resolve(scheduled(5, 1, place === "host" ? "Digest" : "Backup")))
    vi.mocked(botUpdateTask).mockImplementation((place) => Promise.resolve(scheduled(5, 1, place === "host" ? "Digest" : "Backup")))
    vi.mocked(botDeleteTask).mockResolvedValue()
    render()
    const rows = [...container.querySelectorAll("[data-scheduled-task]")]
    expect(rows).toHaveLength(2)
    const runButton = (row: Element) => [...row.querySelectorAll("button")].find((button) => button.textContent === "Run now") ?? null
    await click(runButton(rows[1] ?? container))
    expect(botRunTask).toHaveBeenLastCalledWith("mac", 1, 5)
    await click(runButton(rows[0] ?? container))
    expect(botRunTask).toHaveBeenLastCalledWith("host", 1, 5)
    await click(rows[1]?.querySelector('[aria-label="Enable Backup"]') ?? null)
    expect(botUpdateTask).toHaveBeenLastCalledWith("mac", 1, 5, expect.objectContaining({ enabled: false }))
    await click(rows[1]?.querySelector('[aria-label="Delete Backup"]') ?? null)
    expect(botDeleteTask).toHaveBeenLastCalledWith("mac", 1, 5)
    expect(scheduledStore.get().get("mac")?.tasks.map((task) => task.name)).toEqual([])
    expect(scheduledStore.get().get("host")?.tasks.map((task) => task.name)).toEqual(["Digest"])
    await click(rows[0]?.querySelector('[aria-label="Delete Digest"]') ?? null)
    expect(botDeleteTask).toHaveBeenLastCalledWith("host", 1, 5)
  })

  it("starts a new scheduled task on the first agent with its machine tag", async () => {
    render()
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "New scheduled task") ?? null)
    expect(container.querySelector("[data-scheduled-form]")?.textContent).toContain("vps")
    expect(container.querySelector('[data-slot="task-form"]')).not.toBeNull()
  })
})

describe("new task machine picker", () => {
  const editor = { place: "host", task: null, status: "backlog" as const }

  const render = (places: readonly PlaceSnapshot[], defaultBot: number | null = null, place = "host") => {
    act(() => {
      root.render(
        <TaskForm botsByPlace={bots} defaultBot={defaultBot} editor={{ ...editor, place }} places={places} sessions={[]} onDone={() => {}} />,
      )
    })
  }

  it("shows a machine picker only with several connected machines", () => {
    render([host])
    expect(byLabel("Place")).toBeNull()
    act(() => {
      root.render(null)
    })
    render([host, mac])
    expect(byLabel("Place")).not.toBeNull()
  })

  it("creates the task on the machine picked in the dialog", async () => {
    vi.mocked(createWorkTask).mockResolvedValue(workTask(1))
    render([host, mac], 1)
    const place = byLabel("Place")
    const macOption = [...(place?.querySelectorAll("[role=radio], button, label") ?? [])].find((node) => node.textContent === "mac")
    await click(macOption ?? null)
    edited(titleInput(), "Ship it")
    submitted()
    expect(createWorkTask).toHaveBeenCalledWith("mac", expect.objectContaining({ title: "Ship it", botId: null, workerSessionId: null }))
  })

  it("creates on the opening machine with the filtered agent by default", () => {
    vi.mocked(createWorkTask).mockResolvedValue(workTask(1))
    render([host, mac], 1, "mac")
    edited(titleInput(), "Back up")
    submitted()
    expect(createWorkTask).toHaveBeenCalledWith("mac", expect.objectContaining({ title: "Back up", botId: 1 }))
  })
})

describe("polling every connected machine", () => {
  const Probe = ({ places }: { places: readonly string[] }) => {
    useTasksRefresh(places, true)
    useScheduledRefresh(
      places.map((place) => ({ place, bots: [1] })),
      true,
    )
    return null
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(listWorkTasks).mockResolvedValue([])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const polled = () => vi.mocked(listWorkTasks).mock.calls.map(([place]) => place)

  it("refreshes each machine at once and on every interval, and follows machines connecting and leaving", async () => {
    await act(async () => {
      root.render(<Probe places={["host", "mac"]} />)
      await Promise.resolve()
    })
    expect(polled().sort()).toEqual(["host", "mac"])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(polled().sort()).toEqual(["host", "host", "mac", "mac"])
    vi.mocked(listWorkTasks).mockClear()
    await act(async () => {
      root.render(<Probe places={["host"]} />)
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(polled()).toEqual(["host", "host"])
    vi.mocked(listWorkTasks).mockClear()
    await act(async () => {
      root.render(<Probe places={["host", "mac"]} />)
      await Promise.resolve()
    })
    expect(polled().sort()).toEqual(["host", "mac"])
  })
})
