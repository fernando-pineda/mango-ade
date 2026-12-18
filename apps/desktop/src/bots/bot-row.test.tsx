import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  listBots: vi.fn(),
  botOrganization: vi.fn(() => Promise.resolve({ folders: [], groups: [] })),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { createAttachment } from "@/components/ai-elements/prompt-attachments"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot, workspaceStore } from "@/state/workspace"

import { BotRow } from "./bot-row"
import { getBotDraftFiles, setBotDraftFiles } from "./drafts"
import { deleteBot, listBots, type Bot } from "./ipc"
import {
  BOT_ACTIVITY_STORAGE_KEY,
  BOT_SEEN_STORAGE_KEY,
  botActivityStore,
  botSeenStore,
  botsStore,
  getBotLastActivityMs,
  isBotUnseen,
  markBotViewed,
  recordBotActivity,
  refreshBots,
  removeBot,
  resetBotActivityAndSeen,
} from "./store"

function makeBot(id: number, name = `Bot ${String(id)}`): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: null,
      effort: null,
      soul: "",
      instructions: "",
      extra_args: "",
    },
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

  it("records activity when a reply finishes and flags it unseen until viewed", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: true }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(0)

    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(1000)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    vi.setSystemTime(2500)
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: true }])
    await refreshBots("local")
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(2500)
    expect(isBotUnseen("local", 1, false)).toBe(true)
    expect(isBotUnseen("local", 1, true)).toBe(false)

    markBotViewed("local", 1)
    expect(isBotUnseen("local", 1, false)).toBe(false)
    vi.useRealTimers()
  })

  it("does not record activity while a bot stays idle or keeps replying", async () => {
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(0)
    vi.mocked(listBots).mockResolvedValue([{ bot: makeBot(1), replying: true }])
    await refreshBots("local")
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBe(0)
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

  it("drops the draft attachments of a deleted agent", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL")
    const attachment = createAttachment(new File(["png"], "shot.png", { type: "image/png" }))
    setBotDraftFiles("local", 1, [attachment])
    await removeBot("local", 1)
    expect(getBotDraftFiles("local", 1)).toEqual([])
    expect(revoke).toHaveBeenCalledWith(attachment.url)
    revoke.mockRestore()
  })

  it("drops the draft attachments of agents that disappear from the list", async () => {
    const gone = createAttachment(new File(["png"], "gone.png", { type: "image/png" }))
    const kept = createAttachment(new File(["png"], "kept.png", { type: "image/png" }))
    setBotDraftFiles("local", 2, [gone])
    setBotDraftFiles("local", 1, [kept])
    setBotDraftFiles("host", 2, [gone])
    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    expect(getBotDraftFiles("local", 2)).toEqual([])
    expect(getBotDraftFiles("local", 1)).toEqual([kept])
    expect(getBotDraftFiles("host", 2)).toEqual([gone])
    setBotDraftFiles("local", 1, [])
    setBotDraftFiles("host", 2, [])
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
