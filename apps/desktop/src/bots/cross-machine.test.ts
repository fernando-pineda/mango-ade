import { beforeEach, describe, expect, it, vi } from "vitest"

const mockInvoke = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  Channel: class {
    onmessage: ((value: unknown) => void) | null = null
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}))

import type { PlaceSnapshot } from "@/lib/ipc"
import { viewStore } from "@/state/view"

import { listAllBots, messageBot, type ListedBot } from "./ipc"
import {
  aggregateBots,
  botsStore,
  dispatchBotReport,
  getCachedBotHistory,
  openBotTarget,
  resetBotHistoryCache,
  resolveBotTarget,
  setCachedBotHistory,
  shownBotStore,
  subscribeBotReport,
} from "./store"

function listedBot(id: number, name: string, replying = false): ListedBot {
  return {
    bot: {
      id,
      spec: {
        name,
        avatar: { shape: "circle", color: "#22c55e" },
        provider: "provider-a",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        turn_reminder: "",
      },
    },
    replying,
  }
}

const PLACES: PlaceSnapshot[] = [
  {
    place: "host",
    label: "vps",
    status: { kind: "connected", daemonVersion: "1.2.0", display: true },
    sessions: [],
  },
  {
    place: "local",
    label: "mac",
    status: { kind: "connected", daemonVersion: "1.2.0", display: true },
    sessions: [],
  },
]

describe("cross-machine bot aggregation and routing", () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    resetBotHistoryCache()
  })

  it("aggregates remote and local bots with their place labels and resolves targets", () => {
    botsStore.set(
      new Map([
        ["host", { bots: [listedBot(1, "Beta", true), listedBot(2, "Shared")], providers: null, error: null, providersError: null }],
        ["local", { bots: [listedBot(1, "Alpha", false), listedBot(2, "Shared")], providers: null, error: null, providersError: null }],
      ]),
    )

    const all = aggregateBots(PLACES)
    expect(all.map((entry) => `${entry.place}:${entry.placeLabel}:${String(entry.listed.bot.id)}:${entry.listed.bot.spec.name}`)).toEqual([
      "host:vps:1:Beta",
      "host:vps:2:Shared",
      "local:mac:1:Alpha",
      "local:mac:2:Shared",
    ])

    expect(resolveBotTarget(PLACES, "vps:1")?.listed.bot.spec.name).toBe("Beta")
    expect(resolveBotTarget(PLACES, "host:1")?.listed.bot.spec.name).toBe("Beta")
    expect(resolveBotTarget(PLACES, "vps:Beta")?.place).toBe("host")
    expect(resolveBotTarget(PLACES, "mac:1")?.listed.bot.spec.name).toBe("Alpha")
    expect(resolveBotTarget(PLACES, "Beta")?.place).toBe("host")
    expect(resolveBotTarget(PLACES, "1")?.place).toBe("local")
    expect(resolveBotTarget(PLACES, "Shared")).toBeNull()
  })

  it("routes openBotTarget to the remote host place and bot id", () => {
    botsStore.set(
      new Map([
        ["host", { bots: [listedBot(5, "RemoteOps")], providers: null, error: null, providersError: null }],
        ["local", { bots: [listedBot(5, "LocalOps")], providers: null, error: null, providersError: null }],
      ]),
    )

    const opened = openBotTarget(PLACES, "vps:5")
    expect(opened?.place).toBe("host")
    expect(opened?.listed.bot.id).toBe(5)
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 5 })
    expect(viewStore.get()).toBe("bots")
  })

  it("isolates incoming peer-bot reports by place even when bot ids match", () => {
    setCachedBotHistory("host", 1, { messages: [], replying: null })
    setCachedBotHistory("local", 1, { messages: [], replying: null })
    const hostSeen: string[] = []
    const localSeen: string[] = []
    const unsubHost = subscribeBotReport("host", 1, (msg) => {
      const part = msg.parts[0]
      if (part?.type === "text") hostSeen.push(part.text)
    })
    const unsubLocal = subscribeBotReport("local", 1, (msg) => {
      const part = msg.parts[0]
      if (part?.type === "text") localSeen.push(part.text)
    })

    dispatchBotReport({
      place: "host",
      bot: 1,
      message: {
        role: "system",
        kind: "agent-report",
        agent: { session: 1, name: "Alpha (mac)", program: null },
        parts: [{ type: "text", text: "deploy check from mac" }],
        sentAtMs: 5000,
      },
    })

    unsubHost()
    unsubLocal()

    expect(hostSeen).toEqual(["deploy check from mac"])
    expect(localSeen).toEqual([])
    expect(getCachedBotHistory("host", 1)?.messages).toHaveLength(1)
    expect(getCachedBotHistory("local", 1)?.messages).toHaveLength(0)
  })

  it("validates listAllBots and routes messageBot through Tauri invoke", async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        place: "host",
        placeLabel: "vps",
        bot: listedBot(3, "RemoteBot").bot,
        replying: false,
      },
    ])
    const listed = await listAllBots()
    expect(mockInvoke).toHaveBeenCalledWith("all_bots")
    expect(listed).toHaveLength(1)
    expect(listed[0]?.place).toBe("host")
    expect(listed[0]?.placeLabel).toBe("vps")

    mockInvoke.mockResolvedValueOnce(undefined)
    await messageBot("host", 3, "mac", 1, "Alpha", "ping")
    expect(mockInvoke).toHaveBeenCalledWith("message_bot", {
      place: "host",
      bot: 3,
      fromPlace: "mac",
      fromBot: 1,
      fromName: "Alpha",
      message: "ping",
    })
  })
})