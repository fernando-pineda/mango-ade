import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}))

vi.mock("rift-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("rift-ds")>()),
  Drawer: ({
    open,
    title,
    heading,
    footer,
    children,
  }: {
    open: boolean
    title: string
    heading?: ReactNode
    footer?: ReactNode
    children?: ReactNode
  }) =>
    open ? (
      <section aria-label={title}>
        {heading}
        {children}
        {footer}
      </section>
    ) : null,
}))

import type { Bot } from "@/bots/ipc"
import { botsStore, shownBotStore } from "@/bots/store"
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
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
        [
          "mac",
          {
            bots: [{ bot: bot(2, "Mac Bot"), replying: false }],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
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
        onNewAgent={() => {}}
        onSelectSession={() => {}}
      />,
    )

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
    expect(html).toContain('aria-label="VPS Bot actions"')
    expect(html).toContain('aria-label="Primary sections"')
    expect(html).toContain("Settings")
  })
})
