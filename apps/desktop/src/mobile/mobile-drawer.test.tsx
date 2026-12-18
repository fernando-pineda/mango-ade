import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}))

import type { Bot } from "@/bots/ipc"
import { botsStore, organizationStore, shownBotStore } from "@/bots/store"
import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore } from "@/state/view"
import { workspaceStore } from "@/state/workspace"

import { MobileDrawer } from "./mobile-drawer"

function bot(id: number, name: string): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: null,
      effort: null,
      soul: "",
      instructions: "",
      extra_args: "",
    },
  }
}

function entry(place: string, id: number, name: string): SessionEntry {
  return {
    key: `${place}:${String(id)}`,
    place,
    placeLabel: place === "host" ? "vps" : "Mac",
    parentKey: null,
    agentKey: `${place}:${String(id)}`,
    session: {
      id,
      parent: null,
      name,
      cwd: "/repo",
      state: "working",
      statusText: null,
      lastActivityMs: 1,
      program: "agy",
      running: true,
      mobileViewing: false,
      ownerBot: null,
    },
  }
}

const HOST: PlaceSnapshot = {
  place: "host",
  label: "vps",
  status: { kind: "connected", daemonVersion: "1", display: true },
  sessions: [],
}
const MAC: PlaceSnapshot = {
  place: "mac",
  label: "Mac",
  status: { kind: "connected", daemonVersion: "1", display: false },
  sessions: [],
}
const LOCAL: PlaceSnapshot = {
  place: "local",
  label: "this mac",
  status: { kind: "connected", daemonVersion: "1", display: false },
  sessions: [],
}

describe("mobile drawer multi-host", () => {
  beforeEach(() => {
    placesStore.set({ places: [HOST, MAC, LOCAL], sessions: new Map(), displays: new Set() })
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: bot(1, "VPS Bot"), replying: false }],
            providers: [{ id: "demo", label: "Demo", status: { state: "ready" }, imageGeneration: false }],
            error: null,
            providersError: null,
          },
        ],
        [
          "mac",
          {
            bots: [{ bot: bot(2, "Mac Bot"), replying: false }],
            providers: [{ id: "demo", label: "Demo", status: { state: "ready" }, imageGeneration: false }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    organizationStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    workspaceStore.set({ ...workspaceStore.get(), pinned: [], pinnedBots: [], collapsed: [], layouts: {}, tabs: {}, active: null })
  })

  it("shows sessions and bots from every remote machine at once", () => {
    const sessions = new Map<string, SessionEntry>([
      ["host:1", entry("host", 1, "VPS agent")],
      ["mac:2", entry("mac", 2, "Mac agent")],
    ])
    const html = renderToStaticMarkup(
      <MobileDrawer
        activeSessionKey={null}
        open
        places={[HOST, MAC, LOCAL]}
        sessions={sessions}
        onClose={() => {}}
        onSelectSession={() => {}}
      />,
    )

    expect(html).toContain('aria-label="New session"')
    expect(html).toContain("data-mobile-new-session")
    expect(html).toContain('aria-label="New persistent agent"')
    expect(html).toContain('data-mobile-place="host"')
    expect(html).toContain('data-mobile-place="mac"')
    expect(html).toContain('data-mobile-session="host:1"')
    expect(html).toContain('data-mobile-session="mac:2"')
    expect(html).toContain("VPS agent")
    expect(html).toContain("Mac agent")
    expect(html).toContain('data-mobile-bot="host:1"')
    expect(html).toContain('data-mobile-bot="mac:2"')
    expect(html).toContain("VPS Bot")
    expect(html).toContain("Mac Bot")
  })

  it("ends in the Vault, Settings and Machines footer", () => {
    const html = renderToStaticMarkup(
      <MobileDrawer activeSessionKey={null} open places={[HOST, MAC, LOCAL]} sessions={new Map()} onClose={() => {}} onSelectSession={() => {}} />,
    )
    const footer = html.slice(html.indexOf('aria-label="Primary sections"'))
    const order = ["vault", "settings"].map((id) => footer.indexOf(`data-mobile-nav="${id}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(footer.indexOf('aria-label="Machines"')).toBeGreaterThan(order[1] ?? Infinity)
    expect(footer).toContain('data-footer-machines="bg-emerald-400"')
    expect(footer).toContain("grid-cols-3")
    expect(footer).not.toContain("grid-cols-4")
    expect(footer).not.toContain('aria-label="Keep awake"')
  })

  it("renders as a persistent tablet rail without a backdrop that collapses instead of closing", () => {
    const sessions = new Map<string, SessionEntry>([["host:1", entry("host", 1, "VPS agent")]])
    const html = renderToStaticMarkup(
      <MobileDrawer activeSessionKey={null} open places={[HOST, MAC]} rail sessions={sessions} onClose={() => {}} onSelectSession={() => {}} />,
    )

    expect(html).toContain("data-mobile-sidebar-rail")
    expect(html).toContain('aria-label="Collapse sidebar"')
    expect(html).toContain('data-mobile-session="host:1"')
    expect(html).toContain('aria-label="Primary sections"')
    expect(html).not.toContain("data-mobile-drawer-backdrop")
    expect(html).not.toContain("data-mobile-drawer-panel")
    expect(renderToStaticMarkup(
      <MobileDrawer activeSessionKey={null} open={false} places={[HOST]} rail sessions={sessions} onClose={() => {}} onSelectSession={() => {}} />,
    )).toBe("")
  })

  it("nests a folder's agents and groups, lists root groups and offers new groups and folders", () => {
    organizationStore.set(
      new Map([
        [
          "host",
          {
            folders: [{ id: 3, name: "Launch" }],
            groups: [
              { group: { id: 5, spec: { name: "War room", members: [{ bot: 1, reply_without_mention: true }] }, folder: 3 }, replying: [1] },
              { group: { id: 6, spec: { name: "Standup", members: [{ bot: 1, reply_without_mention: false }] }, folder: null }, replying: [] },
            ],
          },
        ],
      ]),
    )
    botsStore.set(new Map([["host", { bots: [{ bot: bot(1, "VPS Bot"), replying: false, folder: 3 }], providers: null, error: null, providersError: null }]]))
    const html = renderToStaticMarkup(
      <MobileDrawer activeSessionKey={null} open places={[HOST]} sessions={new Map()} onClose={() => {}} onSelectSession={() => {}} />,
    )
    const order = ['data-mobile-folder="folder:launch"', 'data-mobile-group="group:host:5"', 'data-mobile-bot="host:1"', 'data-mobile-group="group:host:6"'].map((marker) =>
      html.indexOf(marker),
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
    expect(html).toContain("War room")
    expect(html).toContain('aria-label="New group or folder"')
    workspaceStore.set({ ...workspaceStore.get(), collapsed: ["folder:launch"] })
    const collapsed = renderToStaticMarkup(
      <MobileDrawer activeSessionKey={null} open places={[HOST]} sessions={new Map()} onClose={() => {}} onSelectSession={() => {}} />,
    )
    expect(collapsed).toContain('data-mobile-folder="folder:launch"')
    expect(collapsed).not.toContain('data-mobile-bot="host:1"')
    expect(collapsed).not.toContain('data-mobile-group="group:host:5"')
    expect(collapsed).toContain('data-mobile-group="group:host:6"')
  })
})
