import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

import type { ScheduledTask } from "@/bots/scheduled-tasks"
import { botsStore } from "@/bots/store"
import { MobileDrawer } from "@/mobile/mobile-drawer"
import { MobileTasksView } from "@/mobile/mobile-tasks-view"
import { SidebarTabs, selectSidebarTab, sidebarTab } from "@/sidebar/sidebar-tabs"
import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { workspaceStore } from "@/state/workspace"

import { boardColumns } from "./board"
import { listedBot, session, workTask } from "./fixtures"
import { KanbanBoard } from "./kanban-board"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { tasksStore } from "./store"
import { placeWorkers } from "./task-dialog"
import { openWorker } from "./tasks-view"

const noop = () => {}

const host: PlaceSnapshot = {
  place: "host",
  label: "vps",
  status: { kind: "connected", daemonVersion: "1.12.0", display: false },
} as PlaceSnapshot

const bots = [listedBot(1, "Lead"), listedBot(2, "Scout", "#38bdf8")]
const worker = session(9, "builder")
const tasks = [
  workTask(1, { title: "Plan the release", botId: 1, priority: "high", description: "Notes and links" }),
  workTask(2, { title: "Build the board", status: "in_progress", botId: 1, workerSessionId: 9, workerName: "builder" }),
  workTask(3, { title: "Review copy", status: "review", botId: 2, workerSessionId: 44, workerName: "copy check" }),
]

const scheduled: ScheduledTask = {
  id: 5,
  botId: 2,
  name: "Morning digest",
  prompt: "Summarize the inbox",
  schedule: { kind: "cron", expression: "0 9 * * 1-5" },
  enabled: true,
  lastRunMs: null,
  nextRunMs: 1700086400000,
  lastStatus: "succeeded",
  lastOutput: null,
}

beforeEach(() => {
  viewStore.set("terminals")
  placesStore.set({ places: [host], sessions: new Map([[worker.key, worker]]), displays: new Set() })
  botsStore.set(new Map([["host", { bots, providers: [], error: null, providersError: null }]]))
  tasksStore.set(new Map([["host", { tasks, error: null, actionError: null, loaded: true }]]))
})

describe("sidebar tabs", () => {
  it("renders an Agents and a Tasks tab that follow the current view", () => {
    const agents = renderToStaticMarkup(<SidebarTabs />)
    expect(agents).toContain('role="tablist"')
    expect(agents).toContain('aria-controls="sidebar-panel-agents" aria-selected="true"')
    expect(agents).toContain('aria-selected="false" class=')
    expect(agents).not.toContain('aria-controls="sidebar-panel-tasks"')
    selectSidebarTab("tasks")
    expect(viewStore.get()).toBe("tasks")
    expect(renderToStaticMarkup(<SidebarTabs />)).toContain('aria-controls="sidebar-panel-tasks" aria-selected="true"')
    viewStore.set("vault")
    expect(sidebarTab(viewStore.get())).toBe("agents")
  })

  it("jumps from a task's worker to its terminal under Agents", () => {
    viewStore.set("tasks")
    openWorker(worker)
    expect(viewStore.get()).toBe("terminals")
    expect(sidebarTab(viewStore.get())).toBe("agents")
    expect(workspaceStore.get().active).toBe(worker.agentKey)
  })
})

describe("kanban board", () => {
  it("shows four columns with counts, cards with priority, agent and worker state", () => {
    const html = renderToStaticMarkup(
      <KanbanBoard
        bots={bots}
        columns={boardColumns(tasks, { agent: "all", query: "" })}
        place="host"
        sessions={placesStore.get().sessions}
        tasks={tasks}
        onAddTask={noop}
        onMoveTask={noop}
        onOpenTask={noop}
        onOpenWorker={noop}
      />,
    )
    for (const column of ["backlog", "in_progress", "review", "done"]) {
      expect(html).toContain(`data-kanban-column="${column}"`)
    }
    expect(html.match(/data-column-count="">(\d)</g)).toEqual([
      'data-column-count="">1<',
      'data-column-count="">1<',
      'data-column-count="">1<',
      'data-column-count="">0<',
    ])
    expect(html).toContain("Plan the release")
    expect(html).toContain("Notes and links")
    expect(html).toContain('data-priority="high"')
    expect(html).toContain('data-task-agent="1"')
    expect(html).toContain('aria-label="Open worker builder"')
    expect(html).toContain('data-task-worker="ended"')
    expect(html).toContain("copy check")
    expect(html).toContain('aria-label="Move Plan the release"')
  })

  it("lists the place's live sessions as workers, the agent's own first, without agent terminals", () => {
    const other = { ...session(10, "another"), key: "host:10" }
    const terminal = { ...session(11, "lead terminal"), key: "host:11" }
    const remote = { ...session(12, "remote"), place: "local", key: "local:12" }
    other.session = { ...other.session, ownerBot: 2 }
    const withTerminal = [{ ...listedBot(1, "Lead"), terminal: 11 }, listedBot(2, "Scout")]
    const workers = placeWorkers("host", [other, terminal, worker, remote], withTerminal, 1)
    expect(workers.map((entry) => entry.session.name)).toEqual(["builder", "another"])
  })
})

describe("scheduled tasks", () => {
  it("shows every agent's scheduled task with its controls", () => {
    const html = renderToStaticMarkup(<ScheduledTasksPanel bots={bots} error={null} place="host" tasks={[scheduled]} />)
    expect(html).toContain("Morning digest")
    expect(html).toContain("Scout")
    expect(html).toContain("Cron 0 9 * * 1-5")
    expect(html).toContain("Completed")
    expect(html).toContain("Run now")
    expect(html).toContain('aria-label="Enable Morning digest"')
    expect(html).toContain('aria-label="Edit Morning digest"')
    expect(html).toContain('aria-label="Delete Morning digest"')
    expect(html).toContain("New scheduled task")
  })
})

describe("mobile tasks", () => {
  it("shows column pills with counts including Scheduled, and the backlog cards", () => {
    const html = renderToStaticMarkup(<MobileTasksView places={[host]} onOpenDrawer={noop} onSelectSession={noop} />)
    for (const tab of ["backlog", "in_progress", "review", "done", "scheduled"]) {
      expect(html).toContain(`data-mobile-task-tab="${tab}"`)
    }
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("Plan the release")
    expect(html).not.toContain("Build the board")
    expect(html).toContain('aria-label="New task"')
  })

  it("puts the Agents and Tasks tabs in the drawer and shows the agent filter under Tasks", () => {
    viewStore.set("tasks")
    const html = renderToStaticMarkup(<MobileDrawer open places={[host]} activeSessionKey={null} onClose={noop} onSelectSession={noop} />)
    expect(html).toContain('data-sidebar-tab="agents"')
    expect(html).toContain('data-sidebar-tab="tasks"')
    expect(html).toContain('id="sidebar-panel-tasks"')
    expect(html).toContain("All agents")
    expect(html).toContain('data-task-filter="1"')
  })
})
