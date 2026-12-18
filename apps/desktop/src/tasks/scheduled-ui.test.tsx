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
import { MobileScheduledView } from "@/mobile/mobile-scheduled-view"
import { SidebarTabs, selectSidebarTab, sidebarTab } from "@/sidebar/sidebar-tabs"
import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { listedBot, placedScheduled } from "./fixtures"
import { filterScheduled, placeAgents, scheduledCounts } from "./placed"
import { scheduledFilterStore, scheduledStore } from "./scheduled"
import { ScheduledSidebar } from "./scheduled-sidebar"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { ScheduledView } from "./scheduled-view"

const noop = () => {}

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

const macTask: ScheduledTask = { ...scheduledTask, id: 5, botId: 1, name: "Mac nightly" }

const scheduled = [placedScheduled("host", "vps", scheduledTask), placedScheduled("mac", "mac", macTask)]

function rowNames(html: string): string[] {
  return [...html.matchAll(/aria-label="Edit ([^"]+)"/g)].map((match) => match[1] ?? "")
}

beforeEach(() => {
  viewStore.set("terminals")
  scheduledFilterStore.set("all")
  placesStore.set({ places: [host, mac], sessions: new Map(), displays: new Set() })
  botsStore.set(
    new Map([
      ["host", { bots: hostBots, providers: [], error: null, providersError: null }],
      ["mac", { bots: macBots, providers: [], error: null, providersError: null }],
    ]),
  )
  scheduledStore.set(
    new Map([
      ["host", { tasks: [scheduledTask], error: null, loaded: true }],
      ["mac", { tasks: [macTask], error: null, loaded: true }],
    ]),
  )
})

describe("sidebar tabs", () => {
  it("renders an Agents and a Scheduled tab that follow the current view", () => {
    const agents = renderToStaticMarkup(<SidebarTabs />)
    expect(agents).toContain('role="tablist"')
    expect(agents).toMatch(/<button(?=[^>]*aria-controls="sidebar-panel-agents")(?=[^>]*aria-selected="true")[^>]*>/)
    expect(agents).not.toContain('aria-controls="sidebar-panel-scheduled"')
    selectSidebarTab("scheduled")
    expect(viewStore.get()).toBe("scheduled")
    const tabs = renderToStaticMarkup(<SidebarTabs />)
    expect(tabs).toMatch(/<button(?=[^>]*aria-controls="sidebar-panel-scheduled")(?=[^>]*aria-selected="true")[^>]*>/)
    viewStore.set("vault")
    expect(sidebarTab(viewStore.get())).toBe("agents")
  })
})

describe("scheduled filter", () => {
  it("keeps one machine's agent apart from the same numeric agent on another machine", () => {
    expect(filterScheduled(scheduled, "all").map((entry) => entry.task.name)).toEqual(["Morning digest", "Mac nightly"])
    expect(filterScheduled(scheduled, "mac:1").map((entry) => entry.task.name)).toEqual(["Mac nightly"])
    expect(filterScheduled(scheduled, "host:1")).toEqual([])
    expect([...scheduledCounts(scheduled)]).toEqual([
      ["host:2", 1],
      ["mac:1", 1],
    ])
  })
})

describe("scheduled sidebar", () => {
  const counts = new Map([
    ["host:2", 1],
    ["mac:1", 1],
  ])

  const sidebar = (agent = "all") => renderToStaticMarkup(<ScheduledSidebar agent={agent} agents={bots} counts={counts} total={2} />)

  it("lists every machine's agents with their machine tag and scheduled count", () => {
    const html = sidebar()
    expect(html).not.toContain('aria-label="Place"')
    const rows = html.split("<button").filter((row) => row.includes("data-scheduled-filter="))
    expect(rows.map((row) => row.match(/data-scheduled-filter="([^"]+)"/)?.[1])).toEqual(["all", "host:1", "host:2", "mac:1"])
    expect(rows[0]).toMatch(/All agents<\/span><span[^>]*>2</)
    expect(rows[1]).toMatch(/Lead<\/span><span[^>]*data-place-tag="">vps<\/span><span[^>]*>0</)
    expect(rows[3]).toMatch(/Rover<\/span><span[^>]*data-place-tag="">mac<\/span><span[^>]*>1</)
  })

  it("selects the agent on its own machine only", () => {
    const rows = sidebar("mac:1").split("<button").filter((row) => row.includes("data-scheduled-filter="))
    expect(rows.filter((row) => row.includes('aria-pressed="true"')).map((row) => row.match(/data-scheduled-filter="([^"]+)"/)?.[1])).toEqual(["mac:1"])
  })
})

describe("scheduled view", () => {
  it("shows every machine's scheduled tasks under a Scheduled header", () => {
    const html = renderToStaticMarkup(<ScheduledView />)
    expect(html.slice(html.indexOf("<header"), html.indexOf("</header>"))).toContain("Scheduled")
    expect(rowNames(html)).toEqual(["Morning digest", "Mac nightly"])
  })

  it("narrows the list to the agent picked in the sidebar", () => {
    scheduledFilterStore.set("mac:1")
    expect(rowNames(renderToStaticMarkup(<ScheduledView />))).toEqual(["Mac nightly"])
  })

  it("falls back to every agent when the picked agent is gone", () => {
    scheduledFilterStore.set("mac:9")
    expect(rowNames(renderToStaticMarkup(<ScheduledView />))).toEqual(["Morning digest", "Mac nightly"])
  })

  it("keeps the empty state when no machine is connected", () => {
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    expect(renderToStaticMarkup(<ScheduledView />)).toContain("No machine connected")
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

describe("mobile scheduled", () => {
  afterEach(() => {
    scheduledFilterStore.set("all")
  })

  it("shows both machines' scheduled tasks with tags and no machine subtitle", () => {
    const html = renderToStaticMarkup(<MobileScheduledView places={[host, mac]} onOpenDrawer={noop} />)
    expect(rowNames(html)).toEqual(["Morning digest", "Mac nightly"])
    expect(html.match(/data-place-tag="">(vps|mac)</g)).toEqual(['data-place-tag="">vps<', 'data-place-tag="">mac<'])
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
    expect(header).toContain("Scheduled")
    expect(header).not.toContain("vps")
    expect(header).not.toContain("mac")
  })

  it("narrows the list to the agent picked in the drawer", () => {
    scheduledFilterStore.set("host:2")
    expect(rowNames(renderToStaticMarkup(<MobileScheduledView places={[host, mac]} onOpenDrawer={noop} />))).toEqual(["Morning digest"])
  })

  it("puts the Agents and Scheduled tabs in the drawer and shows each machine's agents under Scheduled", () => {
    viewStore.set("scheduled")
    const html = renderToStaticMarkup(<MobileDrawer open places={[host, mac]} activeSessionKey={null} onClose={noop} onSelectSession={noop} />)
    expect(html).toContain('data-sidebar-tab="agents"')
    expect(html).toContain('data-sidebar-tab="scheduled"')
    expect(html).toContain('id="sidebar-panel-scheduled"')
    expect(html).toContain("All agents")
    expect(html).toContain('data-scheduled-filter="host:1"')
    expect(html).toContain('data-scheduled-filter="mac:1"')
    expect(html).not.toContain('aria-label="Place"')
  })
})
