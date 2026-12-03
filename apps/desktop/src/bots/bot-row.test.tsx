import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./chat", () => ({
  BotChat: () => null,
}))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

vi.mock("./ipc", () => ({
  botHistory: vi.fn(),
  stopBot: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  onBotReport: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot, workspaceStore } from "@/state/workspace"

import { BotRow } from "./bot-row"
import { historyToUi } from "./chunks"
import { botHistory, deleteBot, listBots, type Bot, type StoredMessage } from "./ipc"
import {
  BOT_ACTIVITY_STORAGE_KEY,
  BOT_SEEN_STORAGE_KEY,
  botActivityStore,
  botSeenStore,
  botsStore,
  dispatchBotReport,
  getBotLastActivityMs,
  isBotUnseen,
  markBotSeen,
  recordBotActivity,
  refreshBots,
  removeBot,
  resetBotActivityAndSeen,
  resetBotHistoryCache,
  setCachedBotHistory,
  setLiveBotAvatarState,
} from "./store"

function makeBot(id: number, name = `Bot ${String(id)}`): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: "model-a",
      effort: null,
      soul: "",
      instructions: "",
      turn_reminder: "",
    },
  }
}

function reportMessage(text: string, sentAtMs: number): StoredMessage {
  return {
    role: "system",
    kind: "agent-report",
    agent: { session: 12, name: "worker", program: "shell" },
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key: string) {
      return data.get(key) ?? null
    },
    key(index: number) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key: string) {
      data.delete(key)
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    },
  }
}

describe("bot activity, seen tracking, and merged bot rows", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", createMemoryStorage())
    resetBotHistoryCache()
    resetBotActivityAndSeen()
    botsStore.set(new Map())
    viewStore.set("terminals")
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    workspaceStore.set({ ...workspaceStore.get(), pinned: [], pinnedBots: [] })
    vi.mocked(deleteBot).mockResolvedValue(undefined)
    vi.mocked(listBots).mockResolvedValue([])
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("tracks lastActivityMs from reports, cached history, live avatar state, and replying transitions", async () => {
    dispatchBotReport({ place: "local", bot: 1, message: reportMessage("Report 1", 1000) })
    expect(getBotLastActivityMs("local", 1)).toBe(1000)
    expect(isBotUnseen("local", 1, false)).toBe(true)

    markBotSeen("local", 1, 1000)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    setCachedBotHistory(
      "local",
      1,
      historyToUi({
        messages: [
          { role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1200 },
          { role: "assistant", parts: [{ type: "text", text: "Hello" }], sentAtMs: 1500 },
        ],
        replying: null,
      }),
    )
    expect(getBotLastActivityMs("local", 1)).toBe(1500)
    expect(isBotUnseen("local", 1, false)).toBe(true)
    expect(isBotUnseen("local", 1, true)).toBe(false)

    markBotSeen("local", 1)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    setLiveBotAvatarState("local", 1, "working")
    const afterWork = getBotLastActivityMs("local", 1)
    expect(afterWork).toBeGreaterThan(1500)
    setLiveBotAvatarState("local", 1, "idle")
    expect(getBotLastActivityMs("local", 1)).toBeGreaterThan(afterWork)
    setLiveBotAvatarState("local", 1, null)

    markBotSeen("local", 1)
    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: true }])
    await refreshBots("local")
    const duringReply = getBotLastActivityMs("local", 1)
    expect(duringReply).toBeGreaterThan(afterWork)

    markBotSeen("local", 1)
    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBeGreaterThan(duringReply)
    expect(isBotUnseen("local", 1, false)).toBe(true)
  })

  it("persists botSeen and botActivity in localStorage and prunes deleted bots", async () => {
    recordBotActivity("local", 1, 4000)
    markBotSeen("local", 1, 3000)
    recordBotActivity("local", 2, 5000)

    expect(JSON.parse(localStorage.getItem(BOT_ACTIVITY_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 4000,
      "local:2": 5000,
    })
    expect(JSON.parse(localStorage.getItem(BOT_SEEN_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 3000,
    })

    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: false }])
    togglePinBot("local", 1)
    togglePinBot("local", 2)
    togglePinBot("host", 7)
    await refreshBots("local")
    expect(botActivityStore.get()).toEqual({ "local:1": 4000 })
    expect(botSeenStore.get()).toEqual({ "local:1": 3000 })
    expect(workspaceStore.get().pinnedBots).toEqual(["local:1", "host:7"])

    await removeBot("local", 1)
    expect(botActivityStore.get()).toEqual({})
    expect(botSeenStore.get()).toEqual({})
  })

  it("renders the rolled-up worker state on the bot row", () => {
    const bot = makeBot(1, "Builder")
    const html = renderToStaticMarkup(
      <BotRow
        collapsed={false}
        entering={false}
        entry={{
          key: "local:1",
          place: "local",
          placeLabel: "local",
          listed: { bot, replying: false },
          avatarState: "idle",
          unseen: false,
        }}
        hasWorkers
        selected={false}
        workers={[
          {
            id: 10,
            parent: null,
            name: "worker",
            cwd: "/",
            state: "working",
            statusText: null,
            lastActivityMs: 0,
            program: null,
            running: true,
            mobileViewing: false,
            ownerBot: 1,
          },
        ]}
        onToggleCollapse={() => {}}
      />,
    )
    expect(html).toContain('data-bot="local:1"')
    expect(html).toContain('data-bot-state="working"')
    expect(html).toContain('data-state="working"')
  })
})
