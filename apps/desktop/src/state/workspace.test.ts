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