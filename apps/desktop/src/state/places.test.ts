import { describe, expect, it, vi } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

let push: (snapshot: PlaceSnapshot) => void = () => undefined

vi.mock("@/lib/ipc", () => ({
  onPlace: (listener: (snapshot: PlaceSnapshot) => void) => {
    push = listener
    return Promise.resolve(() => undefined)
  },
  loadPlaces: () => Promise.resolve([]),
}))

const { hasDisplay, startPlaces } = await import("@/state/places")

function host(status: PlaceSnapshot["status"]): PlaceSnapshot {
  return { place: "host", label: "vps", status, sessions: [] }
}

describe("places", () => {
  it("keeps a place's displays while its connection is lost", async () => {
    await startPlaces()
    push(host({ kind: "connected", daemonVersion: "1", display: true }))
    push(host({ kind: "lost", reason: "network" }))
    push(host({ kind: "connecting" }))
    expect(hasDisplay("host:4")).toBe(true)

    push(host({ kind: "connected", daemonVersion: "1", display: false }))
    expect(hasDisplay("host:4")).toBe(false)
  })

  it("reconciles closed worker panes on reconnect and drops previous host panes on host switch", async () => {
    const { openSession, pruneGone, splitPane, workspaceStore } = await import("@/state/workspace")
    const { panes } = await import("@/layout/tree")
    const { agentsToNotify } = await import("@/notifications/agent-changes")
    const { placeOf, placesStore } = await import("@/state/places")

    const makeSession = (
      id: number,
      parent: number | null,
      name: string,
      state: "working" | "waiting" | "done" | null,
      running: boolean,
    ) => ({
      id,
      parent,
      name,
      cwd: "/repo",
      state,
      statusText: null,
      lastActivityMs: 1000,
      program: "agy",
      running,
      mobileViewing: false,
    })

    const isGone = (key: string) => {
      const { places, sessions } = placesStore.get()
      const snapshot = places.find((known) => known.place === placeOf(key))
      return snapshot?.status.kind === "connected" && !sessions.has(key)
    }

    push({
      place: "host",
      label: "vps",
      status: { kind: "connected", daemonVersion: "1", display: true },
      sessions: [
        makeSession(10, null, "Mango ADE", "working", true),
        makeSession(60, 10, "multi-provider-cli", "working", true),
      ],
    })
    const layoutOf = (agentKey: string) => {
      const agent = workspaceStore.get().layouts[agentKey]
      if (!agent) throw new Error(`missing layout for ${agentKey}`)
      return agent
    }

    openSession("host:10", "host:10")
    const rootPane = layoutOf("host:10").focused
    splitPane(rootPane, "right", "host:60")
    expect(panes(layoutOf("host:10").layout).map((pane) => pane.session)).toEqual([
      "host:10",
      "host:60",
    ])

    const beforeDisconnect = placesStore.get().sessions
    push({
      place: "host",
      label: "vps",
      status: { kind: "lost", reason: "network" },
      sessions: [
        makeSession(10, null, "Mango ADE", "working", true),
        makeSession(60, 10, "multi-provider-cli", "working", true),
      ],
    })
    pruneGone(isGone)
    expect(panes(layoutOf("host:10").layout)).toHaveLength(2)

    push({
      place: "host",
      label: "vps",
      status: { kind: "connected", daemonVersion: "1", display: true },
      sessions: [makeSession(10, null, "Mango ADE", "done", true)],
    })
    const notify = agentsToNotify(beforeDisconnect, placesStore.get().sessions, null, true)
    expect(notify.map((entry) => entry.key)).toEqual(["host:10"])

    pruneGone(isGone)
    expect(panes(layoutOf("host:10").layout).map((pane) => pane.session)).toEqual(["host:10"])

    pruneGone((key) => key.startsWith("host:"))
    expect(workspaceStore.get().layouts["host:10"]).toBeUndefined()
    expect(workspaceStore.get().active).toBeNull()
  })
})
