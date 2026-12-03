import { describe, expect, it, vi } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

let push: (snapshot: PlaceSnapshot) => void = () => undefined
let removed: (place: PlaceSnapshot["place"]) => void = () => undefined
let load: () => Promise<PlaceSnapshot[]> = () => Promise.resolve([])

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  return {
    ...actual,
    onPlace: (listener: (snapshot: PlaceSnapshot) => void) => {
      push = listener
      return Promise.resolve(() => undefined)
    },
    onPlaceRemoved: (listener: (place: PlaceSnapshot["place"]) => void) => {
      removed = listener
      return Promise.resolve(() => undefined)
    },
    loadPlaces: () => load(),
  }
})

const { hasDisplay, placeOf, removePlace, startPlaces } = await import("@/state/places")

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
      ownerBot: null,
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

  it("orders host first, additional remotes in backend order, and local last", async () => {
    load = () =>
      Promise.resolve([
        { place: "local", label: "mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
        { place: "mac", label: "Mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
        { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
      ])
    await startPlaces()
    const { placesStore } = await import("@/state/places")
    expect(placesStore.get().places.map((snapshot) => snapshot.place)).toEqual(["host", "mac", "local"])
    expect(placeOf("mac:12")).toBe("mac")
    expect(placeOf("host:12")).toBe("host")
    expect(placeOf("local:12")).toBe("local")
    expect(placeOf("bad_place:12")).toBeNull()
    expect(placeOf("mac")).toBeNull()
    load = () => Promise.resolve([])
  })

  it("drops a removed place from places, sessions and displays", async () => {
    const { placesStore } = await import("@/state/places")
    await startPlaces()
    push({
      place: "mac",
      label: "Mac",
      status: { kind: "connected", daemonVersion: "1", display: true },
      sessions: [
        {
          id: 7,
          parent: null,
          name: "worker",
          cwd: "/repo",
          state: "working",
          statusText: null,
          lastActivityMs: 1,
          program: "agy",
          running: true,
          mobileViewing: false,
          ownerBot: null,
        },
      ],
    })
    expect(placesStore.get().sessions.has("mac:7")).toBe(true)
    expect(placesStore.get().displays.has("mac")).toBe(true)
    removed("mac")
    expect(placesStore.get().places.some((snapshot) => snapshot.place === "mac")).toBe(false)
    expect(placesStore.get().sessions.has("mac:7")).toBe(false)
    expect(placesStore.get().displays.has("mac")).toBe(false)
    push({
      place: "mac",
      label: "Mac",
      status: { kind: "connected", daemonVersion: "1", display: true },
      sessions: [],
    })
    removePlace("mac")
    expect(placesStore.get().places.some((snapshot) => snapshot.place === "mac")).toBe(false)
  })

  it("does not merge a place removed while the initial load is in flight", async () => {
    const { placesStore } = await import("@/state/places")
    let resolveLoad: (snapshots: PlaceSnapshot[]) => void = () => undefined
    const loadCalled = vi.fn(
      () =>
        new Promise<PlaceSnapshot[]>((resolve) => {
          resolveLoad = resolve
        }),
    )
    load = loadCalled
    const starting = startPlaces()
    await vi.waitFor(() => {
      expect(loadCalled).toHaveBeenCalled()
    })
    removed("mac")
    resolveLoad([
      { place: "mac", label: "Mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
    ])
    await starting
    expect(placesStore.get().places.some((snapshot) => snapshot.place === "mac")).toBe(false)
    load = () => Promise.resolve([])
  })
})
