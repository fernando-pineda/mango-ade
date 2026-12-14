import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

import type { ScheduledTask } from "@/bots/scheduled-tasks"
import { botsStore } from "@/bots/store"
import { MobileDrawer } from "@/mobile/mobile-drawer"
import { MobileTasksView, mobileTasksTabStore } from "@/mobile/mobile-tasks-view"
import { SidebarTabs, selectSidebarTab, sidebarTab } from "@/sidebar/sidebar-tabs"
import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { workspaceStore } from "@/state/workspace"

import { boardColumns, placeAgents, placeEntries, type TaskFilter } from "./board"
import { listedBot, placedScheduled, session, workTask } from "./fixtures"
import { dropTargetAt, KanbanBoard } from "./kanban-board"
import { PAGE_SIZE } from "./paged-list"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { scheduledStore } from "./scheduled"
import { taskFilterStore, tasksStore } from "./store"
import { placeWorkers } from "./task-dialog"
import { TasksSidebar } from "./tasks-sidebar"
import { openWorker, TasksView } from "./tasks-view"

const noop = () => {}

const allAgents: TaskFilter = { agent: "all", query: "" }

const manyDone = Array.from({ length: 100 }, (_, index) => workTask(1000 + index, { title: `Shipped ${String(index)}`, status: "done" }))

function cardIds(html: string): number[] {
  return [...html.matchAll(/data-task-id="(\d+)"/g)].map((match) => Number(match[1]))
}

const host: PlaceSnapshot = {
  place: "host",
  label: "vps",
  status: { kind: "connected", daemonVersion: "1.12.0", display: false },
} as PlaceSnapshot

const mac: PlaceSnapshot = {
  place: "mac",
  label: "mac",
  status: { kind: "connected", daemonVersion: "1.12.0", display: false },
} as PlaceSnapshot

const hostBots = [listedBot(1, "Lead"), listedBot(2, "Scout", "#38bdf8")]
const macBots = [listedBot(1, "Rover", "#22c55e")]
const bots = placeAgents([host, mac], new Map([
  ["host", { bots: hostBots, providers: [], error: null, providersError: null }],
  ["mac", { bots: macBots, providers: [], error: null, providersError: null }],
]))
const worker = session(9, "builder")
const hostTasks = [
  workTask(1, { title: "Plan the release", botId: 1, priority: "high", description: "Notes and links" }),
  workTask(2, { title: "Build the board", status: "in_progress", botId: 1, workerSessionId: 9, workerName: "builder" }),
  workTask(3, { title: "Review copy", status: "review", botId: 2, workerSessionId: 44, workerName: "copy check" }),
]
const macTasks = [workTask(1, { title: "Back up the mac", botId: 1 }), workTask(2, { title: "Update brew", status: "review" })]
const tasks = placeEntries(
  [host, mac],
  new Map([
    ["host", { tasks: hostTasks }],
    ["mac", { tasks: macTasks }],
  ]),
)

const scheduledTask: ScheduledTask = {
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

const scheduled = [placedScheduled("host", "vps", scheduledTask), placedScheduled("mac", "mac", { ...scheduledTask, id: 5, botId: 1, name: "Mac nightly" })]

beforeEach(() => {
  viewStore.set("terminals")
  taskFilterStore.set({ agent: "all", query: "" })
  placesStore.set({ places: [host, mac], sessions: new Map([[worker.key, worker]]), displays: new Set() })
  botsStore.set(
    new Map([
      ["host", { bots: hostBots, providers: [], error: null, providersError: null }],
      ["mac", { bots: macBots, providers: [], error: null, providersError: null }],
    ]),
  )
  tasksStore.set(
    new Map([
      ["host", { tasks: hostTasks, error: null, actionError: null, loaded: true }],
      ["mac", { tasks: macTasks, error: null, actionError: null, loaded: true }],
    ]),
  )
  scheduledStore.set(new Map([["host", { tasks: [scheduledTask], error: null, loaded: true }]]))
})

describe("sidebar tabs", () => {
  it("renders an Agents and a Tasks tab that follow the current view", () => {
    const agents = renderToStaticMarkup(<SidebarTabs />)
    expect(agents).toContain('role="tablist"')
    expect(agents).toMatch(/<button(?=[^>]*aria-controls="sidebar-panel-agents")(?=[^>]*aria-selected="true")[^>]*>/)
    expect(agents).toContain('aria-selected="false" class=')
    expect(agents).not.toContain('aria-controls="sidebar-panel-tasks"')
    selectSidebarTab("tasks")
    expect(viewStore.get()).toBe("tasks")
    const tasks = renderToStaticMarkup(<SidebarTabs />)
    expect(tasks).toMatch(/<button(?=[^>]*aria-controls="sidebar-panel-tasks")(?=[^>]*aria-selected="true")[^>]*>/)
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
  const board = (filter: TaskFilter = allAgents, entries = tasks) =>
    renderToStaticMarkup(
      <KanbanBoard
        agents={bots}
        columns={boardColumns(entries, filter)}
        filter={filter}
        sessions={placesStore.get().sessions}
        tasks={entries}
        onAddTask={noop}
        onMoveTask={noop}
        onOpenTask={noop}
        onOpenWorker={noop}
      />,
    )

  it("shows four columns with counts, cards with priority, agent and worker state", () => {
    const html = board()
    for (const column of ["backlog", "in_progress", "review", "done"]) {
      expect(html).toContain(`data-kanban-column="${column}"`)
    }
    expect(html.match(/data-column-count="">(\d)</g)).toEqual([
      'data-column-count="">2<',
      'data-column-count="">1<',
      'data-column-count="">2<',
      'data-column-count="">0<',
    ])
    expect(html).toContain("Plan the release")
    expect(html).toContain("Notes and links")
    expect(html).toContain('data-priority="high"')
    expect(html).toContain('aria-label="Open worker builder"')
    expect(html).toContain('data-task-worker="ended"')
    expect(html).toContain("copy check")
    expect(html).toContain('aria-label="Move Plan the release"')
  })

  it("tags every card with its machine and resolves each owner on that machine", () => {
    const html = board()
    expect(html.match(/data-place-tag="">(vps|mac)</g)).toEqual([
      'data-place-tag="">vps<',
      'data-place-tag="">mac<',
      'data-place-tag="">vps<',
      'data-place-tag="">mac<',
      'data-place-tag="">vps<',
    ])
    const backlog = html.slice(html.indexOf('data-kanban-column="backlog"'), html.indexOf('data-kanban-column="in_progress"'))
    expect(backlog).toMatch(/data-task-key="host:1"[\s\S]*Lead[\s\S]*data-place-tag="">vps</)
    expect(backlog).toMatch(/data-task-key="mac:1"[\s\S]*Rover[\s\S]*data-place-tag="">mac</)
  })

  it("filters one machine's agent without showing the same numeric agent on the other machine", () => {
    const hostLead = board({ agent: "host:1", query: "" })
    expect(cardIds(hostLead)).toEqual([1, 2])
    expect(hostLead).not.toContain("Back up the mac")
    const macRover = board({ agent: "mac:1", query: "" })
    expect(cardIds(macRover)).toEqual([1])
    expect(macRover).toContain("Back up the mac")
    expect(macRover).not.toContain("Plan the release")
  })

  it("lists the place's live sessions as workers, the agent's own first", () => {
    const other = { ...session(10, "another"), key: "host:10" }
    const remote = { ...session(12, "remote"), place: "mac", key: "mac:12" }
    other.session = { ...other.session, ownerBot: 2 }
    const workers = placeWorkers("host", [other, worker, remote], 1)
    expect(workers.map((entry) => entry.session.name)).toEqual(["builder", "another"])
  })
})

describe("tasks sidebar", () => {
  const counts = new Map([
    ["host:1", 2],
    ["host:2", 1],
    ["mac:1", 1],
    [null, 1],
  ])

  const sidebar = (agent = "all") =>
    renderToStaticMarkup(<TasksSidebar agent={agent} agents={bots} counts={counts} scheduled={scheduled} onShowScheduled={noop} />)

  it("has no machine switcher and tags every agent with its machine like the Agents list", () => {
    const html = sidebar()
    expect(html).not.toContain('aria-label="Place"')
    expect(html).not.toContain("segmented")
    const rows = html.split("<button").filter((row) => row.includes("data-task-filter="))
    expect(rows.map((row) => row.match(/data-task-filter="([^"]+)"/)?.[1])).toEqual(["all", "host:1", "host:2", "mac:1", "unassigned"])
    expect(rows[1]).toMatch(/Lead<\/span><span class="shrink-0 text-\[11px\] text-text-secondary" data-place-tag="">vps<\/span><span[^>]*>2</)
    expect(rows[3]).toMatch(/Rover<\/span><span class="shrink-0 text-\[11px\] text-text-secondary" data-place-tag="">mac<\/span><span[^>]*>1</)
  })

  it("selects the agent on its own machine only", () => {
    const rows = sidebar("mac:1").split("<button").filter((row) => row.includes("data-task-filter="))
    expect(rows.filter((row) => row.includes('aria-pressed="true"')).map((row) => row.match(/data-task-filter="([^"]+)"/)?.[1])).toEqual(["mac:1"])
  })

  it("tags each scheduled summary with its machine", () => {
    const html = sidebar()
    const rows = html.split("<button").filter((row) => row.includes("data-scheduled-summary-task"))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatch(/Morning digest[\s\S]*data-place-tag="">vps</)
    expect(rows[1]).toMatch(/Mac nightly[\s\S]*data-place-tag="">mac</)
  })
})

describe("tasks view", () => {
  it("shows both machines' cards with no machine subtitle in the header", () => {
    const html = renderToStaticMarkup(<TasksView />)
    expect(cardIds(html)).toEqual([1, 1, 2, 2, 3])
    expect(html).toContain("Back up the mac")
    expect(html).toContain("Plan the release")
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
    expect(header).toContain("Tasks")
    expect(header).not.toContain("vps")
    expect(header).not.toContain("mac")
  })

  it("keeps the empty state when no machine is connected", () => {
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    expect(renderToStaticMarkup(<TasksView />)).toContain("No machine connected")
  })
})

describe("paged kanban", () => {
  const manyHost = placeEntries([host], new Map([["host", { tasks: manyDone }]]))
  const withDone = [...tasks, ...manyHost]

  const board = (filter = allAgents) =>
    renderToStaticMarkup(
      <KanbanBoard
        agents={bots}
        columns={boardColumns(withDone, filter)}
        filter={filter}
        sessions={placesStore.get().sessions}
        tasks={withDone}
        onAddTask={noop}
        onMoveTask={noop}
        onOpenTask={noop}
        onOpenWorker={noop}
      />,
    )

  const doneColumn = (html: string) => html.slice(html.indexOf('data-kanban-column="done"'))

  it("mounts one page of a long column while the header counts every task", () => {
    const done = doneColumn(board())
    expect(done).toContain('data-column-count="">100<')
    expect(cardIds(done)).toEqual(manyDone.slice(0, PAGE_SIZE).map((task) => task.id))
    expect(done).toContain(`data-kanban-next="host:${String(manyDone[PAGE_SIZE]?.id)}"`)
    expect(done).toContain('data-load-more=""')
    expect(done).not.toContain(`Shipped ${String(PAGE_SIZE)}<`)
  })

  it("renders short columns whole with no load sentinel", () => {
    const html = board()
    const backlog = html.slice(html.indexOf('data-kanban-column="backlog"'), html.indexOf('data-kanban-column="in_progress"'))
    expect(cardIds(backlog)).toEqual([1, 1])
    expect(backlog).not.toContain("data-load-more")
    expect(backlog).not.toContain("data-kanban-next")
  })

  it("hides the scrollbar on every column", () => {
    expect(board().match(/no-scrollbar[^"]*"[^>]*data-kanban-drop/g)).toHaveLength(4)
  })

  it("hides the scrollbar on the board scroller", () => {
    expect(renderToStaticMarkup(<TasksView />)).toMatch(/no-scrollbar[^"]*"><div[^>]*data-kanban-board/)
  })

  it("narrows the paged columns with the filter", () => {
    const done = doneColumn(board({ agent: "all", query: "Shipped 9" }))
    expect(done).toContain('data-column-count="">11<')
    expect(cardIds(done)).toHaveLength(11)
    expect(done).not.toContain("data-load-more")
  })

  describe("dropping", () => {
    const rect = (top: number) => ({ top, height: 100 }) as DOMRect
    const card = (key: string, top: number) => ({ dataset: { taskKey: key }, getBoundingClientRect: () => rect(top) })
    const stubZone = (cards: ReturnType<typeof card>[], next?: string) => {
      const zone = { dataset: { kanbanDrop: "done", kanbanNext: next }, querySelectorAll: () => cards }
      vi.stubGlobal("document", { elementFromPoint: () => ({ closest: () => zone }) })
    }

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it("drops before the card under the pointer", () => {
      stubZone([card("host:1", 0), card("mac:1", 100)], "host:3")
      expect(dropTargetAt(10, 120, "host:9")).toEqual({ status: "done", before: "mac:1" })
    })

    it("drops below the last rendered card before the first hidden task", () => {
      stubZone([card("host:1", 0), card("mac:1", 100)], "host:3")
      expect(dropTargetAt(10, 400, "host:9")).toEqual({ status: "done", before: "host:3" })
    })

    it("drops at the end of a column with nothing hidden", () => {
      stubZone([card("host:1", 0), card("mac:1", 100)])
      expect(dropTargetAt(10, 400, "host:9")).toEqual({ status: "done", before: null })
    })

    it("skips only the dragged machine's card when measuring", () => {
      stubZone([card("host:1", 0), card("mac:1", 100)])
      expect(dropTargetAt(10, 20, "host:1")).toEqual({ status: "done", before: "mac:1" })
      expect(dropTargetAt(10, 20, "mac:1")).toEqual({ status: "done", before: "host:1" })
    })
  })
})

describe("scheduled tasks", () => {
  it("shows every machine's agents' scheduled tasks with their controls and machine tags", () => {
    const html = renderToStaticMarkup(<ScheduledTasksPanel agents={bots} error={null} tasks={scheduled} />)
    expect(html).toContain("Morning digest")
    expect(html).toContain("Mac nightly")
    expect(html).toContain("Scout")
    expect(html).toContain("Rover")
    expect(html).toContain("Cron 0 9 * * 1-5")
    expect(html).toContain("Completed")
    expect(html).toContain("Run now")
    expect(html).toContain('aria-label="Enable Morning digest"')
    expect(html).toContain('aria-label="Edit Mac nightly"')
    expect(html).toContain('aria-label="Delete Morning digest"')
    expect(html).toContain("New scheduled task")
    expect(html.match(/data-place-tag="">(vps|mac)</g)).toEqual(['data-place-tag="">vps<', 'data-place-tag="">mac<'])
  })

  it("asks for an agent when no machine has one", () => {
    const html = renderToStaticMarkup(<ScheduledTasksPanel agents={[]} error={null} tasks={[]} />)
    expect(html).toContain("Create an agent to schedule prompts.")
  })
})

describe("mobile tasks", () => {
  afterEach(() => {
    mobileTasksTabStore.set("backlog")
  })

  const manyHost = placeEntries([host], new Map([["host", { tasks: manyDone }]]))

  it("mounts one page of a long column, keeps the pill count at the total and hides the scrollbar", () => {
    tasksStore.set(new Map([["host", { tasks: [...hostTasks, ...manyDone], error: null, actionError: null, loaded: true }]]))
    mobileTasksTabStore.set("done")
    const html = renderToStaticMarkup(<MobileTasksView places={[host]} onOpenDrawer={noop} onSelectSession={noop} />)
    expect(cardIds(html)).toEqual(manyHost.slice(0, PAGE_SIZE).map((entry) => entry.task.id))
    expect(html).toMatch(/data-mobile-task-tab="done"[^>]*>Done<span[^>]*>100</)
    expect(html).toContain('data-load-more=""')
    expect(html).toMatch(/no-scrollbar[^"]*"[^>]*data-paged-scroll/)
  })

  it("shows a short column whole with no load sentinel", () => {
    const html = renderToStaticMarkup(<MobileTasksView places={[host, mac]} onOpenDrawer={noop} onSelectSession={noop} />)
    expect(cardIds(html)).toEqual([1, 1])
    expect(html).not.toContain("data-load-more")
  })

  it("shows column pills with counts including Scheduled, and both machines' backlog cards with tags", () => {
    const html = renderToStaticMarkup(<MobileTasksView places={[host, mac]} onOpenDrawer={noop} onSelectSession={noop} />)
    for (const tab of ["backlog", "in_progress", "review", "done", "scheduled"]) {
      expect(html).toContain(`data-mobile-task-tab="${tab}"`)
    }
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("Plan the release")
    expect(html).toContain("Back up the mac")
    expect(html).not.toContain("Build the board")
    expect(html).toContain('aria-label="New task"')
    expect(html.match(/data-place-tag="">(vps|mac)</g)).toEqual(['data-place-tag="">vps<', 'data-place-tag="">mac<'])
  })

  it("drops the machine subtitle from the mobile header", () => {
    const html = renderToStaticMarkup(<MobileTasksView places={[host, mac]} onOpenDrawer={noop} onSelectSession={noop} />)
    expect(html).not.toContain("text-caption-2-regular text-text-secondary")
  })

  it("puts the Agents and Tasks tabs in the drawer and shows each machine's agents under Tasks", () => {
    viewStore.set("tasks")
    const html = renderToStaticMarkup(<MobileDrawer open places={[host, mac]} activeSessionKey={null} onClose={noop} onSelectSession={noop} />)
    expect(html).toContain('data-sidebar-tab="agents"')
    expect(html).toContain('data-sidebar-tab="tasks"')
    expect(html).toContain('id="sidebar-panel-tasks"')
    expect(html).toContain("All agents")
    expect(html).toContain('data-task-filter="host:1"')
    expect(html).toContain('data-task-filter="mac:1"')
    expect(html).not.toContain('aria-label="Place"')
  })
})
