import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

vi.mock("./ipc", () => ({
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import type { Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot, workspaceStore } from "@/state/workspace"

import { BotRow } from "./bot-row"
import { deleteBot, listBots, type Bot } from "./ipc"
import {
  BOT_ACTIVITY_STORAGE_KEY,
  BOT_SEEN_STORAGE_KEY,
  botActivityStore,
  botSeenStore,
  botsStore,
  getBotLastActivityMs,
  isBotUnseen,
  markBotSeen,
  markBotViewed,
  recordBotActivity,
  refreshBots,
  removeBot,
  resetBotActivityAndSeen,
  showBot,
} from "./store"

function makeBot(id: number, name = `Bot ${String(id)}`): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      effort: null,
      soul: "",
      instructions: "",
      extra_args: "",
    },
  }
}

function terminalSession(id: number, state: Session["state"], lastActivityMs: number): Session {
  return {
    id,
    parent: null,
    name: "bot",
    cwd: "/",
    state,
    statusText: null,
    lastActivityMs,
    program: null,
    running: true,
    mobileViewing: false,
    ownerBot: 1,
  }
}

function terminalEntry(session: Session): SessionEntry {
  const key = `local:${String(session.id)}`
  return { key, place: "local", placeLabel: "local", parentKey: null, agentKey: key, session }
}

function showTerminal(session: Session): void {
  placesStore.set({ places: [], sessions: new Map([[`local:${String(session.id)}`, terminalEntry(session)]]), displays: new Set() })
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
    resetBotActivityAndSeen()
    botsStore.set(new Map())
    viewStore.set("terminals")
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    workspaceStore.set({ ...workspaceStore.get(), pinned: [], pinnedBots: [] })
    vi.mocked(deleteBot).mockResolvedValue(undefined)
    vi.mocked(listBots).mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("tracks lastActivityMs from the bot's terminal session", async () => {
    showTerminal(terminalSession(5, "working", 1000))
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), terminal: 5 }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(1000)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    showTerminal(terminalSession(5, "done", 2500))
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(2500)
    expect(isBotUnseen("local", 1, false)).toBe(true)
    expect(isBotUnseen("local", 1, true)).toBe(false)

    markBotSeen("local", 1)
    expect(isBotUnseen("local", 1, false)).toBe(false)
  })

  it("does not flag a bot as unseen the first time this device sees its activity", async () => {
    showTerminal(terminalSession(5, "done", 9000))
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), terminal: 5 }])
    await refreshBots("local")
    expect(isBotUnseen("local", 1, false)).toBe(false)
    expect(botSeenStore.get()).toEqual({ "local:1": 9000 })

    await refreshBots("local")
    expect(isBotUnseen("local", 1, false)).toBe(false)
  })

  it("marks the live terminal activity as seen when a bot is opened, ahead of the poll", async () => {
    showTerminal(terminalSession(5, "working", 1000))
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), terminal: 5 }])
    await refreshBots("local")

    showTerminal(terminalSession(5, "done", 2000))
    showBot("local", 1)
    expect(getBotLastActivityMs("local", 1)).toBe(2000)
    expect(botSeenStore.get()["local:1"]).toBe(2000)

    viewStore.set("terminals")
    await refreshBots("local")
    expect(isBotUnseen("local", 1, false)).toBe(false)
  })

  it("keeps a bot seen when output arrived after the last poll and the owner then leaves it", async () => {
    showTerminal(terminalSession(5, "working", 1000))
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), terminal: 5 }])
    await refreshBots("local")
    showBot("local", 1)

    showTerminal(terminalSession(5, "done", 2600))
    markBotViewed("local", 1)
    viewStore.set("terminals")
    await refreshBots("local")
    expect(isBotUnseen("local", 1, false)).toBe(false)

    showTerminal(terminalSession(5, "done", 3100))
    await refreshBots("local")
    expect(isBotUnseen("local", 1, false)).toBe(true)
  })

  it("persists botSeen and botActivity in localStorage and prunes deleted bots", async () => {
    recordBotActivity("local", 1, 3000)
    recordBotActivity("local", 1, 4000)
    recordBotActivity("local", 2, 5000)

    expect(JSON.parse(localStorage.getItem(BOT_ACTIVITY_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 4000,
      "local:2": 5000,
    })
    expect(JSON.parse(localStorage.getItem(BOT_SEEN_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 3000,
      "local:2": 5000,
    })

    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), terminal: null }])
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
          listed: { bot, terminal: null },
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
