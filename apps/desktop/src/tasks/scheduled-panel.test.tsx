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
  botTasks: vi.fn(),
  botDeleteTask: vi.fn(),
  botUpdateTask: vi.fn(),
}))

import { botDeleteTask, botRunTask, botTasks, botUpdateTask, type ScheduledTask } from "@/bots/scheduled-tasks"
import type { PlaceSnapshot } from "@/lib/ipc"

import { listedBot, placedScheduled } from "./fixtures"
import { placeAgents } from "./placed"
import { SCHEDULED_INTERVAL_MS, scheduledStore, useScheduledRefresh } from "./scheduled"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { useScheduled } from "./use-scheduled"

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

  it("starts a new scheduled task on the agent picked in the filter", async () => {
    act(() => {
      root.render(<ScheduledTasksPanel agents={agents} error={null} filter="mac:1" tasks={entries} />)
    })
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "New scheduled task") ?? null)
    expect(container.querySelector<HTMLSelectElement>("[data-scheduled-form] select")?.value).toBe("mac:1")
  })

  it("starts a new scheduled task on the first agent with its machine tag", async () => {
    render()
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "New scheduled task") ?? null)
    expect(container.querySelector("[data-scheduled-form]")?.textContent).toContain("vps")
    expect(container.querySelector('[data-slot="task-form"]')).not.toBeNull()
  })
})

describe("polling every connected machine", () => {
  const Probe = ({ places }: { places: readonly string[] }) => {
    useScheduledRefresh(
      places.map((place) => ({ place, bots: [1] })),
      true,
    )
    return null
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(botTasks).mockResolvedValue([])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const polled = () => vi.mocked(botTasks).mock.calls.map(([place]) => place)

  it("leaves polling to the view while the sidebar or drawer reads the same tasks", async () => {
    const Sidebar = () => {
      useScheduled([host, mac], false)
      return null
    }
    await act(async () => {
      root.render(<Sidebar />)
      await vi.advanceTimersByTimeAsync(SCHEDULED_INTERVAL_MS)
    })
    expect(polled()).toEqual([])
  })

  it("refreshes each machine at once and on every interval, and follows machines connecting and leaving", async () => {
    await act(async () => {
      root.render(<Probe places={["host", "mac"]} />)
      await Promise.resolve()
    })
    expect(polled().sort()).toEqual(["host", "mac"])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SCHEDULED_INTERVAL_MS)
    })
    expect(polled().sort()).toEqual(["host", "host", "mac", "mac"])
    vi.mocked(botTasks).mockClear()
    await act(async () => {
      root.render(<Probe places={["host"]} />)
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SCHEDULED_INTERVAL_MS)
    })
    expect(polled()).toEqual(["host", "host"])
    vi.mocked(botTasks).mockClear()
    await act(async () => {
      root.render(<Probe places={["host", "mac"]} />)
      await Promise.resolve()
    })
    expect(polled().sort()).toEqual(["host", "mac"])
  })
})
