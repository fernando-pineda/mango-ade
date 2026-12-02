import { describe, expect, it } from "vitest"

import type { PlaceSnapshot, Session, Settings } from "@/lib/ipc"
import { isMobileMode } from "@/lib/platform"
import { sidebarRows } from "@/sidebar/rows"
import type { SessionEntry, SessionKey } from "@/state/places"

import {
  agentFamily,
  encodeTerminalPrompt,
  encodeTouchKey,
  hostPlace,
  hostPlaces,
  hostSessions,
  needsHostSetup,
  offlineBannerMessage,
  resolveActiveMobileSession,
  TOUCH_KEYS,
} from "./mobile-places"

function makeSession(overrides: Partial<Session> & { id: number; name: string }): Session {
  return {
    parent: null,
    cwd: "/home/fernando/project",
    state: "working",
    statusText: null,
    lastActivityMs: 1_000,
    program: "claude",
    running: true,
    mobileViewing: false,
    ...overrides,
  }
}

function makeEntry(place: "host" | "local", session: Session, parentKey: SessionKey | null = null, agentKey?: SessionKey): SessionEntry {
  const key = `${place}:${String(session.id)}`
  return {
    key,
    place,
    placeLabel: place === "host" ? "vps" : "mac",
    parentKey,
    agentKey: agentKey ?? key,
    session,
  }
}

describe("mobile platform detection", () => {
  it("enables mobile mode on iOS or explicit mobile query flag only", () => {
    expect(isMobileMode("", true)).toBe(true)
    expect(isMobileMode("?mobile=1", false)).toBe(true)
    expect(isMobileMode("?mobile=0", false)).toBe(false)
    expect(isMobileMode("", false)).toBe(false)
  })
})

describe("mobile host-only filtering", () => {
  const hostSnapshot: PlaceSnapshot = {
    place: "host",
    label: "vps",
    status: { kind: "connected", daemonVersion: "0.1.0", display: true },
    sessions: [],
  }
  const localSnapshot: PlaceSnapshot = {
    place: "local",
    label: "mac",
    status: { kind: "connected", daemonVersion: "0.1.0", display: true },
    sessions: [],
  }

  it("keeps only the host place and host sessions", () => {
    expect(hostPlace([localSnapshot, hostSnapshot])?.label).toBe("vps")
    expect(hostPlaces([localSnapshot, hostSnapshot])).toEqual([hostSnapshot])
    expect(hostPlaces([localSnapshot])).toEqual([])

    const hostRoot = makeEntry("host", makeSession({ id: 1, name: "ComSec Shield" }))
    const hostChild = makeEntry("host", makeSession({ id: 2, name: "iso-42001", parent: 1 }), "host:1", "host:1")
    const localRoot = makeEntry("local", makeSession({ id: 3, name: "Mac Session" }))
    const sessions = new Map<SessionKey, SessionEntry>([
      [hostRoot.key, hostRoot],
      [hostChild.key, hostChild],
      [localRoot.key, localRoot],
    ])

    const filtered = hostSessions(sessions)
    expect([...filtered.keys()]).toEqual(["host:1", "host:2"])
    const rows = sidebarRows(filtered.values(), new Set(), new Set())
    expect(rows.map((row) => (row.kind === "section" ? `section:${row.title}:${String(row.count)}` : `${row.entry.key}@${String(row.depth)}`))).toEqual([
      "section:Working:1",
      "host:1@0",
      "host:2@1",
    ])
  })

  it("keeps an idle host parent in Working in the mobile drawer while a child worker is working", () => {
    const hostRoot = makeEntry("host", makeSession({ id: 10, name: "Mango ADE", state: null }))
    const hostChild = makeEntry("host", makeSession({ id: 11, name: "worker-1", parent: 10, state: "working" }), "host:10", "host:10")
    const localRoot = makeEntry("local", makeSession({ id: 12, name: "Mac Session", state: "working" }))
    const sessions = new Map<SessionKey, SessionEntry>([
      [hostRoot.key, hostRoot],
      [hostChild.key, hostChild],
      [localRoot.key, localRoot],
    ])

    const filtered = hostSessions(sessions)
    const rows = sidebarRows(filtered.values(), new Set(), new Set())
    expect(rows.map((row) => (row.kind === "section" ? `section:${row.title}:${String(row.count)}` : `${row.entry.key}@${String(row.depth)}`))).toEqual([
      "section:Working:1",
      "host:10@0",
      "host:11@1",
    ])
  })

  it("detects when host onboarding is needed", () => {
    const emptySettings: Settings = { host: null, hostError: null, skillFolders: [], appVersion: "0.1.0", protocolVersion: 1 }
    const configuredSettings: Settings = { ...emptySettings, host: { address: "100.64.0.1", name: "vps" } }

    expect(needsHostSetup([], null)).toBe(false)
    expect(needsHostSetup([], emptySettings)).toBe(true)
    expect(needsHostSetup([], configuredSettings)).toBe(false)
    expect(needsHostSetup([hostSnapshot], emptySettings)).toBe(false)
  })
})

describe("mobile offline banner", () => {
  it("stays calm while the host daemon is updating", () => {
    const host: PlaceSnapshot = {
      place: "host",
      label: "vps",
      status: { kind: "updating", targetVersion: "1.5.0" },
      sessions: [],
    }
    expect(offlineBannerMessage(true, host)).toBeNull()
  })
})

describe("mobile session resolution and terminal input encoding", () => {
  it("resolves requested session or falls back to first host root", () => {
    const root = makeEntry("host", makeSession({ id: 10, name: "Mango ADE" }))
    const child = makeEntry("host", makeSession({ id: 11, name: "ios-app", parent: 10 }), "host:10", "host:10")
    const sessions = new Map<SessionKey, SessionEntry>([
      [child.key, child],
      [root.key, root],
    ])

    expect(resolveActiveMobileSession(sessions, "host:11")?.key).toBe("host:11")
    expect(resolveActiveMobileSession(sessions, "host:999")?.key).toBe("host:10")
    expect(agentFamily(sessions, child).map((entry) => entry.key)).toEqual(["host:10", "host:11"])
  })

  it("encodes terminal prompts and touch control sequences", () => {
    expect([...encodeTerminalPrompt("git status")]).toEqual([...new TextEncoder().encode("git status\r")])
    expect([...encodeTerminalPrompt("line1\nline2")]).toEqual([...new TextEncoder().encode("line1\rline2\r")])
    const ctrlC = TOUCH_KEYS.find((key) => key.id === "ctrl-c")
    expect(ctrlC).toBeDefined()
    expect([...encodeTouchKey(ctrlC?.sequence ?? "")]).toEqual([3])
  })
})
