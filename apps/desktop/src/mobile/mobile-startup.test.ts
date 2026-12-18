import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/bots/ipc", () => ({
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  listBots: vi.fn(),
  botOrganization: vi.fn(() => Promise.resolve({ folders: [], groups: [] })),
  setBotProviderEnabled: vi.fn(),
}))

import { listBots, type Bot, type ListedBot } from "@/bots/ipc"
import {
  LAST_SHOWN_BOT_STORAGE_KEY,
  botsLoadedStore,
  botsStore,
  keepPlaces,
  lastShownBot,
  refreshBots,
  shownBotStore,
  type PlaceBots,
} from "@/bots/store"
import type { PlaceId, PlaceSnapshot, Settings } from "@/lib/ipc"
import { viewStore } from "@/state/view"

import { beginStartupRestore, resolveStartupBot, settleStartupRestore } from "./mobile-startup"

function bot(id: number, name: string): ListedBot {
  const spec: Bot["spec"] = {
    name,
    avatar: { shape: "circle", color: "#ff6a1a" },
    provider: "demo",
    model: null,
    effort: null,
    soul: "",
    instructions: "",
    extra_args: "",
  }
  return { bot: { id, spec }, replying: false }
}

function place(id: PlaceId, status: PlaceSnapshot["status"] = { kind: "connected", daemonVersion: "1.11.0", display: false }): PlaceSnapshot {
  return { place: id, label: id, status, sessions: [] }
}

function botsOf(entries: Record<PlaceId, readonly ListedBot[]>): ReadonlyMap<PlaceId, PlaceBots> {
  return new Map(
    Object.entries(entries).map(([id, bots]) => [id, { bots, providers: null, error: null, providersError: null }]),
  )
}

const CONFIGURED: Settings = {
  host: { address: "100.64.0.1", name: "vps" },
  hosts: [],
  hostError: null,
  localRemoteAccess: false,
  skillFolders: [],
  appVersion: "1.11.0",
  protocolVersion: 1,
}

const UNCONFIGURED: Settings = { ...CONFIGURED, host: null }

function load(entries: Record<PlaceId, readonly ListedBot[]>) {
  botsStore.set(botsOf(entries))
  botsLoadedStore.set(new Set(Object.keys(entries)))
}

describe("resolveStartupBot", () => {
  const remotes = [place("host"), place("lab")]

  it("waits while no remote place has been published yet", () => {
    expect(resolveStartupBot([], new Map(), new Set(), { place: "host", bot: 1 })).toBeUndefined()
  })

  it("opens the saved agent once its machine has listed it", () => {
    const byPlace = botsOf({ host: [bot(1, "Ana"), bot(2, "Bo")] })
    expect(resolveStartupBot(remotes, byPlace, new Set(["host"]), { place: "host", bot: 2 })).toEqual({ place: "host", bot: 2 })
  })

  it("keeps waiting for the saved agent's machine instead of falling back early", () => {
    const byPlace = botsOf({ lab: [bot(5, "Lab")] })
    expect(resolveStartupBot(remotes, byPlace, new Set(["lab"]), { place: "host", bot: 2 })).toBeUndefined()
  })

  it("falls back to the first available agent when the saved one was deleted", () => {
    const byPlace = botsOf({ host: [bot(3, "Cy")], lab: [bot(5, "Lab")] })
    expect(resolveStartupBot(remotes, byPlace, new Set(["host", "lab"]), { place: "host", bot: 2 })).toEqual({
      place: "host",
      bot: 3,
    })
  })

  it("falls back to the first available agent when the saved machine is gone or nothing was saved", () => {
    const byPlace = botsOf({ host: [], lab: [bot(5, "Lab")] })
    const loaded = new Set(["host", "lab"])
    expect(resolveStartupBot(remotes, byPlace, loaded, { place: "old", bot: 1 })).toEqual({ place: "lab", bot: 5 })
    expect(resolveStartupBot(remotes, byPlace, loaded, null)).toEqual({ place: "lab", bot: 5 })
  })

  it("keeps waiting through a transient drop but treats an incompatible machine as having no agents", () => {
    const down = [place("host", { kind: "unreachable", reason: "no route" }), place("lab")]
    const byPlace = botsOf({ lab: [bot(5, "Lab")] })
    expect(resolveStartupBot(down, byPlace, new Set(["lab"]), { place: "host", bot: 2 })).toBeUndefined()
    const incompatible = [place("host", { kind: "mismatch", client: 2, daemon: 1, update: "daemon" }), place("lab")]
    expect(resolveStartupBot(incompatible, byPlace, new Set(["lab"]), { place: "host", bot: 2 })).toEqual({
      place: "lab",
      bot: 5,
    })
    expect(resolveStartupBot([place("host", { kind: "invalid", reason: "bad" })], new Map(), new Set(), null)).toBeNull()
  })

  it("returns none only once every machine has answered with zero agents", () => {
    expect(resolveStartupBot(remotes, botsOf({ host: [] }), new Set(["host"]), null)).toBeUndefined()
    expect(resolveStartupBot(remotes, botsOf({ host: [], lab: [] }), new Set(["host", "lab"]), null)).toBeNull()
  })
})

describe("startup restore", () => {
  beforeEach(() => {
    localStorage.clear()
    botsStore.set(new Map())
    botsLoadedStore.set(new Set())
    shownBotStore.set(null)
    viewStore.set("terminals")
  })

  it("persists the last shown agent and never clobbers it with a cleared selection", () => {
    shownBotStore.set({ place: "host", bot: 4 })
    shownBotStore.set(null)
    expect(lastShownBot()).toEqual({ place: "host", bot: 4 })
    localStorage.setItem(LAST_SHOWN_BOT_STORAGE_KEY, "{\"place\":\"../x\",\"bot\":1}")
    expect(lastShownBot()).toBeNull()
  })

  it("opens straight on the saved agent and keeps it while the machine is still connecting", () => {
    localStorage.setItem(LAST_SHOWN_BOT_STORAGE_KEY, JSON.stringify({ place: "host", bot: 2 }))
    beginStartupRestore()
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 2 })

    settleStartupRestore([place("host", { kind: "connecting" })], null)
    settleStartupRestore([place("host", { kind: "connecting" })], CONFIGURED)
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 2 })

    load({ host: [bot(1, "Ana"), bot(2, "Bo")] })
    settleStartupRestore([place("host")], CONFIGURED)
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 2 })
    expect(lastShownBot()).toEqual({ place: "host", bot: 2 })
  })

  it("switches to the first agent once the machine reports the saved one is gone", () => {
    localStorage.setItem(LAST_SHOWN_BOT_STORAGE_KEY, JSON.stringify({ place: "host", bot: 9 }))
    beginStartupRestore()
    load({ host: [bot(1, "Ana"), bot(2, "Bo")] })
    settleStartupRestore([place("host")], CONFIGURED)
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 1 })
    expect(lastShownBot()).toEqual({ place: "host", bot: 1 })
  })

  it("opens the first agent on a first launch and goes to terminals when there are none", () => {
    beginStartupRestore()
    load({ host: [bot(7, "First")] })
    settleStartupRestore([place("host")], CONFIGURED)
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 7 })

    shownBotStore.set(null)
    localStorage.clear()
    beginStartupRestore()
    load({ host: [] })
    settleStartupRestore([place("host")], CONFIGURED)
    expect(viewStore.get()).toBe("terminals")
  })

  it("shows host setup when no machine is configured, even if the selection was cleared first", () => {
    localStorage.setItem(LAST_SHOWN_BOT_STORAGE_KEY, JSON.stringify({ place: "host", bot: 2 }))
    beginStartupRestore()
    shownBotStore.set(null)
    settleStartupRestore([], UNCONFIGURED)
    expect(viewStore.get()).toBe("terminals")
    expect(lastShownBot()).toEqual({ place: "host", bot: 2 })
  })

  it("leaves the user's own choice alone when they pick something before agents load", () => {
    localStorage.setItem(LAST_SHOWN_BOT_STORAGE_KEY, JSON.stringify({ place: "host", bot: 2 }))
    beginStartupRestore()
    viewStore.set("settings")
    load({ host: [bot(1, "Ana")] })
    settleStartupRestore([place("host")], CONFIGURED)
    expect(viewStore.get()).toBe("settings")
    settleStartupRestore([place("host")], CONFIGURED)
    expect(viewStore.get()).toBe("settings")
  })

  it("marks a machine's agents loaded only after a successful listing and prunes removed machines", async () => {
    vi.mocked(listBots).mockRejectedValueOnce(new Error("not connected"))
    await refreshBots("host")
    expect(botsLoadedStore.get().has("host")).toBe(false)
    vi.mocked(listBots).mockResolvedValueOnce([])
    await refreshBots("host")
    expect(botsLoadedStore.get().has("host")).toBe(true)
    keepPlaces([])
    expect(botsLoadedStore.get().has("host")).toBe(false)
  })
})
