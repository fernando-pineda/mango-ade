import { beforeEach, describe, expect, it, vi } from "vitest"

import { TERMINALS } from "@/layout/tabs"
import { panes } from "@/layout/tree"
import type { PlaceId } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"

function entry(place: PlaceId, id: number, parent: number | null, agent: number): SessionEntry {
  return {
    key: `${place}:${String(id)}`,
    place,
    placeLabel: place,
    parentKey: parent === null ? null : `${place}:${String(parent)}`,
    agentKey: `${place}:${String(agent)}`,
    session: { id, parent, name: `s${String(id)}`, cwd: "/", state: null, statusText: null, lastActivityMs: 0, program: null, running: true, mobileViewing: false, ownerBot: null },
  }
}

const SESSIONS = new Map(
  [entry("host", 1, null, 1), entry("host", 2, 1, 1), entry("local", 1, null, 1), entry("local", 2, 1, 1), entry("local", 3, 2, 1)].map(
    (known) => [known.key, known],
  ),
)

async function startApp() {
  vi.resetModules()
  const workspace = await import("@/state/workspace")
  const { selectedRowKey, sidebarRows } = await import("./rows")
  const selected = (sessions: ReadonlyMap<SessionKey, SessionEntry> = SESSIONS, collapsed: readonly SessionKey[] = []) => {
    const { active, layouts } = workspace.workspaceStore.get()
    const rows = sidebarRows(sessions.values(), new Set(), new Set(collapsed))
    return selectedRowKey(rows, sessions, active === null ? undefined : layouts[active])
  }
  const paneOf = (key: SessionKey) => {
    const { active, layouts } = workspace.workspaceStore.get()
    const agent = active === null ? undefined : layouts[active]
    const pane = agent ? panes(agent.layout).find((candidate) => candidate.session === key) : undefined
    if (!pane) throw new Error(`no pane shows ${key}`)
    return pane.id
  }
  return { workspace, selected, paneOf }
}

describe("selected sidebar row", () => {
  beforeEach(() => {
    localStorage.removeItem("mango.workspace.v1")
  })

  it("is nothing before a session is opened", async () => {
    const { selected } = await startApp()
    expect(selected()).toBeNull()
  })

  it("is the root opened from the sidebar, on Host and on Local", async () => {
    const { workspace, selected } = await startApp()
    workspace.openSession("host:1", "host:1")
    expect(selected()).toBe("host:1")
    workspace.openSession("local:1", "local:1")
    expect(selected()).toBe("local:1")
  })

  it("is the child opened from the sidebar, not its agent", async () => {
    const { workspace, selected } = await startApp()
    workspace.openSession("host:1", "host:2")
    expect(selected()).toBe("host:2")
    workspace.openSession("local:1", "local:3")
    expect(selected()).toBe("local:3")
  })

  it("follows a click on another pane", async () => {
    const { workspace, selected, paneOf } = await startApp()
    workspace.openSession("local:1", "local:1")
    workspace.splitPane(paneOf("local:1"), "right", "local:2")
    expect(selected()).toBe("local:2")
    workspace.focusPane(paneOf("local:1"))
    expect(selected()).toBe("local:1")
    workspace.focusPane(paneOf("local:2"))
    expect(selected()).toBe("local:2")
  })

  it("moves to a child an agent creates and places beside itself", async () => {
    const { workspace, selected } = await startApp()
    const { splitBeside } = await import("@/actions")
    workspace.openSession("host:1", "host:1")
    const created = entry("host", 7, 1, 1)
    const sessions = new Map([...SESSIONS, [created.key, created]])
    splitBeside({ place: "host", origin: 1, session: 7, edge: "down" })
    expect(selected(sessions)).toBe("host:7")
  })

  it("is kept after an app restart", async () => {
    const first = await startApp()
    first.workspace.openSession("local:1", "local:1")
    first.workspace.splitPane(first.paneOf("local:1"), "right", "local:3")
    const restarted = await startApp()
    expect(restarted.workspace).not.toBe(first.workspace)
    expect(restarted.selected()).toBe("local:3")
  })

  it("is the nearest shown ancestor when the focused session is inside a collapsed row", async () => {
    const { workspace, selected } = await startApp()
    workspace.openSession("local:1", "local:3")
    expect(selected(SESSIONS, ["local:2"])).toBe("local:2")
    expect(selected(SESSIONS, ["local:1"])).toBe("local:1")
  })

  it("is the session's own row when a session of another agent is placed in this layout", async () => {
    const { workspace, selected, paneOf } = await startApp()
    workspace.openSession("host:1", "host:1")
    workspace.placeSession(paneOf("host:1"), "right", "local:2")
    expect(selected()).toBe("local:2")
  })

  it("is nothing while the focused session is not listed yet", async () => {
    const { workspace, selected } = await startApp()
    workspace.openSession("local:1", "local:3")
    expect(selected(new Map())).toBeNull()
  })

  it("focuses an existing terminal tab instead of overwriting the terminal layout", async () => {
    const { workspace } = await startApp()
    workspace.openSession("host:1", "host:1")
    workspace.openTab("host:1", { kind: "terminal", session: "host:2" })
    workspace.selectTab("host:1", TERMINALS)
    workspace.openSession("local:1", "local:1")

    const before = workspace.workspaceStore.get().layouts["host:1"]
    workspace.openSession("host:1", "host:2")

    const state = workspace.workspaceStore.get()
    expect(state.active).toBe("host:1")
    expect(state.tabs["host:1"]?.active).toBe("terminal:host:2")
    expect(state.layouts["host:1"]).toBe(before)

    workspace.closeTab("host:1", "terminal:host:2")
    workspace.openSession("host:1", "host:2")
    expect(workspace.workspaceStore.get().tabs["host:1"]?.active).toBe(TERMINALS)
    expect(workspace.workspaceStore.get().layouts["host:1"]?.layout).toMatchObject({ kind: "pane", session: "host:2" })
  })
})
