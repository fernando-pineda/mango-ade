import { describe, expect, it } from "vitest"

import { single, split } from "@/layout/tree"
import type { Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

import { AGENT_ACTIONS, agentsToNotify, focusedSession, notificationOptions } from "./agent-changes"

function entry(
  id: number,
  state: Session["state"],
  parent: number | null = null,
  statusText: string | null = null,
  overrides: Partial<Omit<SessionEntry, "session">> & { session?: Partial<Session> } = {},
): SessionEntry {
  const { session: sessionOverrides, ...entryOverrides } = overrides
  return {
    key: `host:${String(id)}`,
    place: "host",
    placeLabel: "host",
    parentKey: parent === null ? null : `host:${String(parent)}`,
    agentKey: `host:${String(parent ?? id)}`,
    ...entryOverrides,
    session: {
      id,
      parent,
      name: `s${String(id)}`,
      cwd: "/",
      state,
      statusText,
      lastActivityMs: 0,
      program: null,
      running: true,
      mobileViewing: false,
      ownerBot: null,
      ...sessionOverrides,
    },
  }
}

function sessions(...entries: SessionEntry[]): ReadonlyMap<SessionKey, SessionEntry> {
  return new Map(entries.map((known) => [known.key, known]))
}

function notified(previous: SessionEntry[], next: SessionEntry[], focused: SessionKey | null = null, enabled = true): string[] {
  return agentsToNotify(sessions(...previous), sessions(...next), focused, enabled).map((known) => known.key)
}

function workspaceShowing(agentKey: SessionKey, focusedKey: SessionKey) {
  const first = single(agentKey)
  const result = split(first, first.id, "right", focusedKey)
  if (!result) throw new Error("split failed")
  const layout: AgentLayout = { layout: result.layout, focused: result.pane.id, zoomed: null }
  return { active: agentKey, layouts: { [agentKey]: layout }, tabs: {} }
}

describe("agents to notify", () => {
  it("notifies an agent that starts waiting or finishes", () => {
    expect(notified([entry(1, "working"), entry(2, "working")], [entry(1, "waiting"), entry(2, "done")])).toEqual([
      "host:1",
      "host:2",
    ])
  })

  it("notifies waiting to done and a first report of waiting", () => {
    expect(notified([entry(1, "waiting"), entry(2, null)], [entry(1, "done"), entry(2, "waiting")])).toEqual([
      "host:1",
      "host:2",
    ])
  })

  it("stays quiet for working, the same state with a new text, a new session and a child", () => {
    expect(
      notified(
        [entry(1, "done"), entry(2, "waiting", null, "plan"), entry(4, "working", 1)],
        [entry(1, "working"), entry(2, "waiting", null, "tests"), entry(3, "waiting"), entry(4, "done", 1)],
      ),
    ).toEqual([])
  })

  it("stays quiet for the focused agent", () => {
    expect(notified([entry(1, "working"), entry(2, "working")], [entry(1, "done"), entry(2, "done")], "host:1")).toEqual([
      "host:2",
    ])
  })

  it("sends nothing while the switch is off", () => {
    expect(notified([entry(1, "working")], [entry(1, "done")], null, false)).toEqual([])
  })

  it("never notifies for orphaned workers or reparented children", () => {
    const orphanBefore = entry(5, "working", 9, null, { parentKey: null, agentKey: "host:5" })
    const orphanAfter = entry(5, "waiting", 9, "waiting on subtask", { parentKey: null, agentKey: "host:5" })
    const reparentedAfter = entry(4, "done", null)
    const misattributedAfter = entry(6, "done", null, null, { agentKey: "host:1" })
    expect(
      notified(
        [entry(1, "working"), entry(4, "working", 1), orphanBefore, entry(6, "working", null, null, { agentKey: "host:1" })],
        [entry(1, "waiting"), reparentedAfter, orphanAfter, misattributedAfter],
      ),
    ).toEqual(["host:1"])
  })
})

describe("focused session", () => {
  const workspace = workspaceShowing("host:1", "host:2")

  it("is the focused pane of the active agent while the window is focused on the terminals", () => {
    expect(focusedSession(workspace, "terminals", true)).toBe("host:2")
  })

  it("is nobody while the window is not focused", () => {
    expect(focusedSession(workspace, "terminals", false)).toBeNull()
  })

  it("is nobody while another view is shown", () => {
    expect(focusedSession(workspace, "vault", true)).toBeNull()
  })

  it("is nobody while the agent shows a display or browser tab", () => {
    const showingDisplay = { ...workspace, tabs: { "host:1": { open: [{ kind: "browser" as const, session: "host:1" }], active: "browser:host:1" } } }
    expect(focusedSession(showingDisplay, "terminals", true)).toBeNull()
  })

  it("is the tab session while the agent shows a terminal tab", () => {
    const showingTerminal = {
      ...workspace,
      tabs: { "host:1": { open: [{ kind: "terminal" as const, session: "host:3" }], active: "terminal:host:3" } },
    }
    expect(focusedSession(showingTerminal, "terminals", true)).toBe("host:3")
  })

  it("is nobody without an active agent", () => {
    expect(focusedSession({ active: null, layouts: {}, tabs: {} }, "terminals", true)).toBeNull()
  })

  it("falls back to workspace.active on mobile when no desktop layout exists and ignores desktop tabs", () => {
    expect(focusedSession({ active: "host:1", layouts: {}, tabs: {} }, "terminals", true, true)).toBe("host:1")
    const withBrowserTab = {
      active: "host:1",
      layouts: {},
      tabs: { "host:1": { open: [{ kind: "browser" as const, session: "host:1" }], active: "browser:host:1" } },
    }
    expect(focusedSession(withBrowserTab, "terminals", true, true)).toBe("host:1")
    expect(focusedSession({ active: "host:1", layouts: {}, tabs: {} }, "terminals", false, true)).toBeNull()
    expect(focusedSession({ active: "host:1", layouts: {}, tabs: {} }, "bots", true, true)).toBeNull()
  })
})

describe("focus and notifications together", () => {
  const workspace = workspaceShowing("host:1", "host:1")
  const previous = [entry(1, "working")]
  const next = [entry(1, "waiting")]

  it("notifies the focused agent once the window loses focus", () => {
    expect(notified(previous, next, focusedSession(workspace, "terminals", false))).toEqual(["host:1"])
  })

  it("notifies the focused agent while another view is shown", () => {
    expect(notified(previous, next, focusedSession(workspace, "settings", true))).toEqual(["host:1"])
  })

  it("stays quiet while the agent is in front of the owner", () => {
    expect(notified(previous, next, focusedSession(workspace, "terminals", true))).toEqual([])
  })
})

describe("notification options", () => {
  it("titles the notification with the agent name and includes session details with statusText while running", () => {
    expect(
      notificationOptions(
        entry(1, "waiting", null, "approve the plan", {
          placeLabel: "vps",
          session: { name: "api", cwd: "/srv/api" },
        }),
      ),
    ).toEqual({
      title: "api",
      body: "Waiting for you · vps\napprove the plan",
      thread: "session:host:1",
      actionTypeId: AGENT_ACTIONS,
      extra: { key: "host:1" },
      avatarPng: null,
    })
  })

  it("falls back to the project folder when statusText is missing and omits Reply after exit", () => {
    const exited = entry(1, "done", null, null, {
      place: "local",
      key: "local:1",
      agentKey: "local:1",
      placeLabel: "Local",
      session: { name: "builder", cwd: "/Users/fernando/worktrees/mango-ade/", running: false },
    })
    expect(notificationOptions(exited)).toEqual({
      title: "builder",
      body: "Done · Local\nmango-ade",
      thread: "session:local:1",
      actionTypeId: null,
      extra: { key: "local:1" },
      avatarPng: null,
    })
  })

  it("avoids duplicating the folder name when it already matches the session name", () => {
    const sameFolder = entry(1, "done", null, "   ", {
      placeLabel: "Local",
      session: { name: "Mango-ADE", cwd: "/Users/fernando/Documents/mango-ade" },
    })
    expect(notificationOptions(sameFolder)).toMatchObject({
      title: "Mango-ADE",
      body: "Done · Local",
    })
  })

  it("omits root cwd fallback and never emits raw null or undefined", () => {
    const rootSession = entry(1, "done", null, null, {
      placeLabel: "host",
      session: { name: "s1", cwd: "/", running: false },
    })
    const options = notificationOptions(rootSession)
    expect(options).toMatchObject({
      title: "s1",
      body: "Done · host",
      actionTypeId: null,
    })
    expect(options.body).not.toMatch(/null|undefined/)
  })
})
