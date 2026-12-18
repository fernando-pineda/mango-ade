import { beforeEach, describe, expect, it, vi } from "vitest"

const LOCAL_BOTS = vi.hoisted(() => [1, 2].map((id) => ({ bot: { id, spec: { name: `Bot ${String(id)}` } }, replying: false, folder: id === 1 ? 7 : null })))

vi.mock("./ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ipc")>()),
  createBotFolder: vi.fn((_place: string, name: string) => Promise.resolve({ id: 42, name })),
  deleteBotFolder: vi.fn(() => Promise.resolve()),
  renameBotFolder: vi.fn((_place: string, folder: number, name: string) => Promise.resolve({ id: folder, name })),
  moveBotToFolder: vi.fn(() => Promise.resolve()),
  moveBotGroupToFolder: vi.fn(() => Promise.resolve()),
  listBots: vi.fn((place: string) => Promise.resolve(place === "local" ? LOCAL_BOTS : [])),
  botOrganization: vi.fn((place: string) => Promise.resolve({ folders: place === "local" ? [{ id: 7, name: "Ops" }] : [], groups: [] })),
}))

import { workspaceStore } from "@/state/workspace"

import { createBotFolder, deleteBotFolder, listBots, moveBotGroupToFolder, moveBotToFolder, renameBotFolder } from "./ipc"
import { moveItem, removeFolder, renameFolder } from "./organization"
import { botsStore, organizationStore, refreshBots } from "./store"

const OPS = {
  key: "folder:ops",
  name: "Ops",
  folders: [
    { place: "local", placeLabel: "local", folder: { id: 7, name: "Ops" } },
    { place: "vps", placeLabel: "vps", folder: { id: 3, name: "ops" } },
  ],
}

describe("folder moves across machines", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    organizationStore.set(new Map([["local", { folders: [{ id: 7, name: "Ops" }], groups: [] }]]))
    botsStore.set(new Map([["local", { bots: LOCAL_BOTS as never, providers: null, error: null, providersError: null }]]))
    workspaceStore.set({ ...workspaceStore.get(), pinnedBots: ["vps:4"], sidebarOrder: ["folder:ops", "folder:empty"], collapsed: ["folder:ops"] })
  })

  it("creates the folder on the agent's machine when only another machine has it, then moves and unpins the agent", async () => {
    await moveItem("vps", { kind: "bot", id: 4, name: "Vee", folder: null }, " ops")
    expect(createBotFolder).toHaveBeenCalledWith("vps", "ops")
    expect(moveBotToFolder).toHaveBeenCalledWith("vps", 4, 42)
    expect(workspaceStore.get().pinnedBots).toEqual([])
  })

  it("reuses the folder that already exists on the machine and skips a move to where the item already is", async () => {
    await moveItem("local", { kind: "group", id: 5, name: "Launch", folder: null }, "OPS")
    expect(createBotFolder).not.toHaveBeenCalled()
    expect(moveBotGroupToFolder).toHaveBeenCalledWith("local", 5, 7)
    await moveItem("local", { kind: "bot", id: 1, name: "Ada", folder: 7 }, "Ops")
    await moveItem("local", { kind: "bot", id: 2, name: "Bob", folder: null }, null)
    expect(moveBotToFolder).not.toHaveBeenCalled()
  })

  it("creates a missing folder once when two drops race and moves by the folder the item is in now", async () => {
    let created = () => {}
    vi.mocked(createBotFolder).mockReturnValueOnce(
      new Promise((resolve) => {
        created = () => {
          resolve({ id: 42, name: "Ops" })
        }
      }),
    )
    const first = moveItem("vps", { kind: "bot", id: 4, name: "Vee", folder: null }, "Ops")
    const second = moveItem("vps", { kind: "bot", id: 5, name: "Wes", folder: null }, "ops")
    created()
    await Promise.all([first, second])
    expect(createBotFolder).toHaveBeenCalledTimes(1)
    expect(moveBotToFolder).toHaveBeenCalledWith("vps", 4, 42)
    expect(moveBotToFolder).toHaveBeenCalledWith("vps", 5, 42)
  })

  it("keeps going on the other machines when one fails and reports which one", async () => {
    vi.mocked(renameBotFolder).mockRejectedValueOnce(new Error("offline"))
    await expect(renameFolder(OPS, "Platform")).rejects.toThrow("Could not rename the folder on local: Error: offline")
    expect(renameBotFolder).toHaveBeenCalledWith("vps", 3, "Platform")
    expect(workspaceStore.get().sidebarOrder).toEqual(["folder:platform", "folder:empty"])
    vi.mocked(deleteBotFolder).mockRejectedValueOnce(new Error("offline"))
    await expect(removeFolder({ ...OPS, key: "folder:platform" })).rejects.toThrow("Could not delete the folder on local: Error: offline")
    expect(deleteBotFolder).toHaveBeenCalledWith("vps", 3)
    expect(workspaceStore.get().sidebarOrder).toEqual(["folder:platform", "folder:empty"])
  })

  it("renames and deletes a folder on every machine that has it and keeps the sidebar keys in step", async () => {
    await renameFolder(OPS, "Platform ")
    expect(renameBotFolder).toHaveBeenCalledWith("local", 7, "Platform")
    expect(renameBotFolder).toHaveBeenCalledWith("vps", 3, "Platform")
    expect(workspaceStore.get().sidebarOrder).toEqual(["folder:platform", "folder:empty"])
    expect(workspaceStore.get().collapsed).toEqual(["folder:platform"])
    await removeFolder({ ...OPS, key: "folder:platform" })
    expect(deleteBotFolder).toHaveBeenCalledWith("local", 7)
    expect(deleteBotFolder).toHaveBeenCalledWith("vps", 3)
    expect(workspaceStore.get().sidebarOrder).toEqual(["folder:empty"])
  })
})

describe("bot list refreshes", () => {
  it("ignores a slow older refresh that lands after a newer one", async () => {
    let stale: (value: Awaited<ReturnType<typeof listBots>>) => void = () => {}
    vi.mocked(listBots).mockReturnValueOnce(
      new Promise((resolve) => {
        stale = resolve
      }),
    )
    const older = refreshBots("local")
    await refreshBots("local")
    expect(botsStore.get().get("local")?.bots.map((listed) => listed.folder)).toEqual([7, null])
    stale([])
    await older
    expect(botsStore.get().get("local")?.bots).toHaveLength(2)
  })
})
