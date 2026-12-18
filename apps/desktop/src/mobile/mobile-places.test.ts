import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PlaceSnapshot, Session, Settings } from "@/lib/ipc"
import { isMobileMode } from "@/lib/platform"
import { sidebarRows } from "@/sidebar/rows"
import type { SessionEntry, SessionKey } from "@/state/places"

import {
  agentFamily,
  encodeTerminalPaste,
  encodeTouchKey,
  enqueueTerminalSend,
  needsHostSetup,
  offlineBannerMessage,
  primaryRemotePlace,
  PROMPT_SETTLE_MS,
  remotePlaces,
  remoteSessions,
  resolveActiveMobileSession,
  submitTerminalPrompt,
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
    ownerBot: null,
    ...overrides,
  }
}

function makeEntry(place: string, session: Session, parentKey: SessionKey | null = null, agentKey?: SessionKey): SessionEntry {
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

describe("mobile remote-only filtering", () => {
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

  it("keeps only remote places and remote sessions", () => {
    expect(primaryRemotePlace([localSnapshot, hostSnapshot])?.label).toBe("vps")
    expect(remotePlaces([localSnapshot, hostSnapshot])).toEqual([hostSnapshot])
    expect(remotePlaces([localSnapshot])).toEqual([])

    const hostRoot = makeEntry("host", makeSession({ id: 1, name: "ComSec Shield" }))
    const hostChild = makeEntry("host", makeSession({ id: 2, name: "iso-42001", parent: 1 }), "host:1", "host:1")
    const localRoot = makeEntry("local", makeSession({ id: 3, name: "Mac Session" }))
    const sessions = new Map<SessionKey, SessionEntry>([
      [hostRoot.key, hostRoot],
      [hostChild.key, hostChild],
      [localRoot.key, localRoot],
    ])

    const filtered = remoteSessions(sessions)
    expect([...filtered.keys()]).toEqual(["host:1", "host:2"])
    const rows = sidebarRows(filtered.values(), new Set(), new Set())
    expect(rows.map((row) => (row.kind === "section" ? `section:${row.title}:${String(row.count)}` : row.kind === "session" ? `${row.entry.key}@${String(row.depth)}` : `bot:${row.entry.key}`))).toEqual([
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

    const filtered = remoteSessions(sessions)
    const rows = sidebarRows(filtered.values(), new Set(), new Set())
    expect(rows.map((row) => (row.kind === "section" ? `section:${row.title}:${String(row.count)}` : row.kind === "session" ? `${row.entry.key}@${String(row.depth)}` : `bot:${row.entry.key}`))).toEqual([
      "section:Working:1",
      "host:10@0",
      "host:11@1",
    ])
  })

  it("detects when host onboarding is needed", () => {
    const emptySettings: Settings = {
      host: null,
      hosts: [],
      hostError: null,
      localRemoteAccess: false,
      skillFolders: [],
      appVersion: "0.1.0",
      protocolVersion: 1,
    }
    const configuredSettings: Settings = { ...emptySettings, host: { address: "100.64.0.1", name: "vps" } }

    expect(needsHostSetup([], null)).toBe(false)
    expect(needsHostSetup([], emptySettings)).toBe(true)
    expect(needsHostSetup([], configuredSettings)).toBe(false)
    expect(needsHostSetup([hostSnapshot], emptySettings)).toBe(false)
    const transient: PlaceSnapshot["status"][] = [
      { kind: "connecting" },
      { kind: "lost", reason: "socket suspended" },
      { kind: "unreachable", reason: "no route" },
    ]
    for (const status of transient) {
      expect(needsHostSetup([{ ...hostSnapshot, status }], emptySettings)).toBe(false)
    }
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
    expect([...encodeTerminalPaste("git status", false)]).toEqual([...new TextEncoder().encode("git status")])
    expect([...encodeTerminalPaste("line1\nline2", false)]).toEqual([...new TextEncoder().encode("line1\rline2")])
    expect([...encodeTerminalPaste("line1\nline2", true)]).toEqual([
      ...new TextEncoder().encode("\x1b[200~line1\rline2\x1b[201~"),
    ])
    const ctrlC = TOUCH_KEYS.find((key) => key.id === "ctrl-c")
    expect(ctrlC).toBeDefined()
    expect([...encodeTouchKey(ctrlC?.sequence ?? "")]).toEqual([3])
  })
})

describe("submitTerminalPrompt", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("sends the text first and Enter alone after the settle delay", async () => {
    const sent: string[] = []
    const send = (bytes: Uint8Array) => {
      sent.push(new TextDecoder().decode(bytes))
      return Promise.resolve()
    }
    const done = submitTerminalPrompt(send, "ship it", true)
    await vi.advanceTimersByTimeAsync(PROMPT_SETTLE_MS - 1)
    expect(sent).toEqual(["\x1b[200~ship it\x1b[201~"])
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(sent).toEqual(["\x1b[200~ship it\x1b[201~", "\r"])
  })

  it("sends a plain shell prompt unbracketed followed by Enter alone", async () => {
    const sent: string[] = []
    const send = (bytes: Uint8Array) => {
      sent.push(new TextDecoder().decode(bytes))
      return Promise.resolve()
    }
    const done = submitTerminalPrompt(send, "git status", false)
    await vi.advanceTimersByTimeAsync(PROMPT_SETTLE_MS)
    await done
    expect(sent).toEqual(["git status", "\r"])
  })

  it("keeps overlapping sends of one session in order", async () => {
    const sent: string[] = []
    const send = (bytes: Uint8Array) => {
      sent.push(new TextDecoder().decode(bytes))
      return Promise.resolve()
    }
    const first = enqueueTerminalSend("host:1", () => submitTerminalPrompt(send, "one", false))
    const second = enqueueTerminalSend("host:1", () => submitTerminalPrompt(send, "two", false))
    const key = enqueueTerminalSend("host:1", () => send(encodeTouchKey("\x03")))
    await vi.advanceTimersByTimeAsync(PROMPT_SETTLE_MS * 2)
    await Promise.all([first, second, key])
    expect(sent).toEqual(["one", "\r", "two", "\r", "\x03"])
  })

  it("keeps the queue alive after a failed send", async () => {
    const failing = enqueueTerminalSend("host:2", () => Promise.reject(new Error("offline")))
    await expect(failing).rejects.toThrow("offline")
    const sent: string[] = []
    await enqueueTerminalSend("host:2", () => {
      sent.push("next")
      return Promise.resolve()
    })
    expect(sent).toEqual(["next"])
  })

  it("does not send Enter when the text write fails", async () => {
    const send = vi.fn().mockRejectedValue(new Error("offline"))
    await expect(submitTerminalPrompt(send, "ship it", false)).rejects.toThrow("offline")
    await vi.advanceTimersByTimeAsync(PROMPT_SETTLE_MS * 2)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe("mobile multi-host places", () => {
  const host: PlaceSnapshot = {
    place: "host",
    label: "vps",
    status: { kind: "connected", daemonVersion: "1", display: true },
    sessions: [],
  }
  const mac: PlaceSnapshot = {
    place: "mac",
    label: "Mac",
    status: { kind: "connected", daemonVersion: "1", display: false },
    sessions: [],
  }
  const local: PlaceSnapshot = {
    place: "local",
    label: "this mac",
    status: { kind: "connected", daemonVersion: "1", display: false },
    sessions: [],
  }

  it("keeps every remote place and session, with the primary remote first", () => {
    expect(remotePlaces([local, mac, host]).map((snapshot) => snapshot.place)).toEqual(["mac", "host"])
    expect(primaryRemotePlace([local, mac, host])?.place).toBe("mac")
    const hostEntry = makeEntry("host", makeSession({ id: 1, name: "vps agent" }))
    const macEntry = makeEntry("mac", makeSession({ id: 2, name: "Mac agent" }))
    const localEntry = makeEntry("local", makeSession({ id: 3, name: "Local agent" }))
    const sessions = new Map<SessionKey, SessionEntry>([
      [hostEntry.key, hostEntry],
      [macEntry.key, macEntry],
      [localEntry.key, localEntry],
    ])
    expect([...remoteSessions(sessions).keys()]).toEqual(["host:1", "mac:2"])
    expect(needsHostSetup([local, mac], { ...emptySettings(), hosts: [] })).toBe(false)
    expect(
      needsHostSetup([local], {
        ...emptySettings(),
        hosts: [{ id: "mac", address: "100.64.0.8", name: "Mac" }],
      }),
    ).toBe(false)
  })

  it("uses the first remote only when no remote is connected", () => {
    const offlineMac: PlaceSnapshot = { ...mac, status: { kind: "unreachable", reason: "offline" } }
    expect(offlineBannerMessage(true, [host, mac])).toBeNull()
    expect(offlineBannerMessage(true, [offlineMac, local])).toBe("Host unreachable — retrying…")
    expect(offlineBannerMessage(false, [host, mac])).toBe("Offline — reconnecting…")
  })
})

function emptySettings(): Settings {
  return {
    host: null,
    hosts: [],
    hostError: null,
    localRemoteAccess: false,
    skillFolders: [],
    appVersion: "0.1.0",
    protocolVersion: 1,
  }
}
