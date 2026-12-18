import { beforeEach, describe, expect, it, vi } from "vitest"

const STORAGE_KEY = "mango.workspace.v1"

describe("workspace pinnedBots", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    vi.resetModules()
  })

  it("toggles pinned bots, persists to localStorage, and restores across reload", async () => {
    const first = await import("@/state/workspace")
    expect(first.workspaceStore.get().pinnedBots).toEqual([])

    first.togglePinBot("local", 1)
    first.togglePinBot("host", 4)
    expect(first.workspaceStore.get().pinnedBots).toEqual(["local:1", "host:4"])

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as { pinnedBots?: string[] }
    expect(stored.pinnedBots).toEqual(["local:1", "host:4"])

    vi.resetModules()
    const reloaded = await import("@/state/workspace")
    expect(reloaded.workspaceStore.get().pinnedBots).toEqual(["local:1", "host:4"])

    reloaded.togglePinBot("local", 1)
    expect(reloaded.workspaceStore.get().pinnedBots).toEqual(["host:4"])
  })

  it("loads legacy workspace storage without pinnedBots", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        pinned: ["local:10"],
        collapsed: [],
        seen: {},
        layouts: {},
        tabs: {},
        active: null,
      }),
    )

    const workspace = await import("@/state/workspace")
    expect(workspace.workspaceStore.get().pinned).toEqual(["local:10"])
    expect(workspace.workspaceStore.get().pinnedBots).toEqual([])
  })

  it("prunes removed bots per place without dropping other places or session state", async () => {
    const workspace = await import("@/state/workspace")
    workspace.togglePin("local:10")
    workspace.togglePinBot("local", 1)
    workspace.togglePinBot("local", 2)
    workspace.togglePinBot("host", 9)

    workspace.prunePinnedBots("local", new Set([2]))
    expect(workspace.workspaceStore.get().pinnedBots).toEqual(["local:2", "host:9"])

    workspace.pruneGone(() => false)
    expect(workspace.workspaceStore.get().pinnedBots).toEqual(["local:2", "host:9"])
  })
})

describe("browser tabs and browserOpened", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    vi.resetModules()
  })

  async function setupPlaces(sessions: { id: number; parent: number | null; name: string }[] = [{ id: 1, parent: null, name: "agent-1" }], hasHostDisplay = true) {
    const places = await import("@/state/places")
    const entries = new Map(
      sessions.map((s) => {
        const rootId = s.parent ?? s.id
        const key = places.sessionKey("host", s.id)
        return [
          key,
          {
            key,
            place: "host" as const,
            placeLabel: "host",
            parentKey: s.parent === null ? null : places.sessionKey("host", s.parent),
            agentKey: places.sessionKey("host", rootId),
            session: {
              id: s.id,
              parent: s.parent,
              name: s.name,
              cwd: "/repo",
              state: null,
              statusText: null,
              lastActivityMs: 0,
              running: true,
              program: null,
              mobileViewing: false,
              ownerBot: null,
            },
          },
        ]
      }),
    )
    places.placesStore.set({
      places: [],
      sessions: entries,
      displays: hasHostDisplay ? new Set(["host"]) : new Set(),
    })
    return places
  }

  it("opens the primary browser tab first, then numbered tabs, and re-opens primary after closing it", async () => {
    await setupPlaces()
    const workspace = await import("@/state/workspace")
    const { tabId } = await import("@/layout/tabs")

    workspace.openBrowserTab("host:1")
    const afterFirst = workspace.workspaceStore.get().tabs["host:1"]
    expect(afterFirst).toEqual({
      open: [{ kind: "browser", session: "host:1" }],
      active: "browser:host:1",
    })

    workspace.openBrowserTab("host:1")
    const afterSecond = workspace.workspaceStore.get().tabs["host:1"]
    expect(afterSecond).toEqual({
      open: [
        { kind: "browser", session: "host:1" },
        { kind: "browser", session: "host:1", tab: 1 },
      ],
      active: "browser:host:1:1",
    })

    workspace.closeTab("host:1", tabId({ kind: "browser", session: "host:1" }))
    expect(workspace.workspaceStore.get().tabs["host:1"]?.open).toEqual([
      { kind: "browser", session: "host:1", tab: 1 },
    ])

    workspace.openBrowserTab("host:1")
    const afterReopen = workspace.workspaceStore.get().tabs["host:1"]
    expect(afterReopen).toEqual({
      open: [
        { kind: "browser", session: "host:1", tab: 1 },
        { kind: "browser", session: "host:1" },
      ],
      active: "browser:host:1",
    })
  })

  it("auto-opens and selects the primary browser tab on the active agent, and does not steal focus when already open", async () => {
    await setupPlaces()
    const workspace = await import("@/state/workspace")
    const actions = await import("@/actions")
    const { TERMINALS } = await import("@/layout/tabs")
    const { viewStore } = await import("@/state/view")

    viewStore.set("terminals")
    workspace.openSession("host:1", "host:1")

    actions.browserOpened({ place: "host", session: 1 })
    expect(workspace.workspaceStore.get().tabs["host:1"]).toEqual({
      open: [{ kind: "browser", session: "host:1" }],
      active: "browser:host:1",
    })

    workspace.selectTab("host:1", TERMINALS)
    expect(workspace.workspaceStore.get().tabs["host:1"]?.active).toBe(TERMINALS)

    actions.browserOpened({ place: "host", session: 1 })
    expect(workspace.workspaceStore.get().tabs["host:1"]).toEqual({
      open: [{ kind: "browser", session: "host:1" }],
      active: TERMINALS,
    })
  })

  it("adds the primary browser tab silently when another agent is active or another view is shown", async () => {
    await setupPlaces([
      { id: 1, parent: null, name: "agent-1" },
      { id: 2, parent: null, name: "agent-2" },
    ])
    const workspace = await import("@/state/workspace")
    const actions = await import("@/actions")
    const { TERMINALS } = await import("@/layout/tabs")
    const { viewStore } = await import("@/state/view")

    viewStore.set("terminals")
    workspace.openSession("host:1", "host:1")

    actions.browserOpened({ place: "host", session: 2 })
    expect(workspace.workspaceStore.get().active).toBe("host:1")
    expect(viewStore.get()).toBe("terminals")
    expect(workspace.workspaceStore.get().tabs["host:2"]).toEqual({
      open: [{ kind: "browser", session: "host:2" }],
      active: TERMINALS,
    })

    viewStore.set("bots")
    actions.browserOpened({ place: "host", session: 1 })
    expect(viewStore.get()).toBe("bots")
    expect(workspace.workspaceStore.get().active).toBe("host:1")
    expect(workspace.workspaceStore.get().tabs["host:1"]).toEqual({
      open: [{ kind: "browser", session: "host:1" }],
      active: TERMINALS,
    })
  })

  it("routes a child session browserOpened event to its parent agent tab strip and ignores places without display", async () => {
    await setupPlaces([
      { id: 1, parent: null, name: "agent-1" },
      { id: 2, parent: 1, name: "worker-2" },
    ])
    const workspace = await import("@/state/workspace")
    const actions = await import("@/actions")
    const { viewStore } = await import("@/state/view")

    viewStore.set("terminals")
    workspace.openSession("host:1", "host:1")

    actions.browserOpened({ place: "host", session: 2 })
    expect(workspace.workspaceStore.get().tabs["host:1"]).toEqual({
      open: [{ kind: "browser", session: "host:2" }],
      active: "browser:host:2",
    })

    actions.browserOpened({ place: "local", session: 9 })
    expect(workspace.workspaceStore.get().tabs["local:9"]).toBeUndefined()
  })
})

describe("workspace sidebar order", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    vi.resetModules()
  })

  it("persists the custom order across a reload and loads older storage without it", async () => {
    const first = await import("@/state/workspace")
    expect(first.workspaceStore.get().sidebarOrder).toEqual([])
    first.setSidebarLayout(["folder:ops", "bot:local:2", "group:local:5"], ["local:1"])
    vi.resetModules()
    const reloaded = await import("@/state/workspace")
    expect(reloaded.workspaceStore.get().sidebarOrder).toEqual(["folder:ops", "bot:local:2", "group:local:5"])
    expect(reloaded.workspaceStore.get().pinnedBots).toEqual(["local:1"])
  })

  it("prunes deleted agents and groups of one machine, renames and forgets folder keys", async () => {
    const workspace = await import("@/state/workspace")
    workspace.setSidebarLayout(["folder:ops", "bot:local:2", "bot:local:3", "group:local:5", "group:local:6", "bot:vps:2"], [])
    workspace.workspaceStore.set({ ...workspace.workspaceStore.get(), collapsed: ["folder:ops"] })
    workspace.pruneSidebarOrder("local", new Set([2]), new Set([6]))
    expect(workspace.workspaceStore.get().sidebarOrder).toEqual(["folder:ops", "bot:local:2", "group:local:6", "bot:vps:2"])
    workspace.renameSidebarKey("folder:ops", "folder:platform")
    expect(workspace.workspaceStore.get().sidebarOrder[0]).toBe("folder:platform")
    expect(workspace.workspaceStore.get().collapsed).toEqual(["folder:platform"])
    workspace.forgetSidebarKey("folder:platform")
    expect(workspace.workspaceStore.get().sidebarOrder).toEqual(["bot:local:2", "group:local:6", "bot:vps:2"])
    expect(workspace.workspaceStore.get().collapsed).toEqual([])
  })

  it("unpins an agent only when it is pinned and expands only a collapsed row", async () => {
    const workspace = await import("@/state/workspace")
    workspace.setSidebarLayout([], ["local:1"])
    workspace.unpinBot("local", 1)
    workspace.unpinBot("local", 1)
    expect(workspace.workspaceStore.get().pinnedBots).toEqual([])
    workspace.workspaceStore.set({ ...workspace.workspaceStore.get(), collapsed: ["folder:ops"] })
    workspace.expandRow("folder:ops")
    workspace.expandRow("folder:ops")
    expect(workspace.workspaceStore.get().collapsed).toEqual([])
  })
})
