import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import type { ChatStatus } from "ai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PlaceId } from "@/lib/ipc"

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

import {
  createBotSyncController,
  useBotBackgroundSync,
  useBotHistory,
  type BotSyncActions,
  type LoadedBotHistory,
} from "./background-sync"
import { historyToUi, type BotUIMessage } from "./chunks"
import { botHistory, deleteBot, listBots, type StoredHistory, type StoredMessage } from "./ipc"
import { PRELOAD_CONCURRENCY, resetBotPreloadQueue, startBotHistoryPreload } from "./history-cache"
import {
  botsStore,
  chatRevisionStore,
  dispatchBotReport,
  getCachedBotHistory,
  keepPlaces,
  removeBot,
  resetBotHistoryCache,
  setCachedBotHistory,
  shownBotStore,
} from "./store"
import { viewStore } from "@/state/view"

function reportMessage(text: string, sentAtMs = 1000): StoredMessage {
  return {
    role: "system",
    kind: "agent-report",
    agent: { session: 12, name: "worker", program: "shell" },
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

function compactionMessage(text: string, sentAtMs = 1500): StoredMessage {
  return {
    role: "system",
    kind: "compaction",
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

function botMessage(text: string, sentAtMs = 2000): StoredMessage {
  return {
    role: "assistant",
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function setup(initialStatus: ChatStatus = "ready") {
  let status: ChatStatus = initialStatus
  let messages: BotUIMessage[] = []
  let watching: BotUIMessage | null = null
  const fetchHistory = vi.fn<(place: "host" | "local", bot: number) => Promise<StoredHistory>>()
  const refreshBots = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const resumeStream = vi.fn<() => Promise<void>>()
  const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const clearError = vi.fn<() => void>()

  const actions: BotSyncActions = {
    getStatus: () => status,
    isUnmounted: () => false,
    setMessages: (update) => {
      messages = typeof update === "function" ? update(messages) : update
    },
    setWatchingReplying: (next) => {
      watching = next
    },
    resumeStream,
    stop,
    clearError,
    fetchHistory,
    refreshBots,
  }

  const controller = createBotSyncController("local", 1, actions)
  return {
    controller,
    fetchHistory,
    refreshBots,
    resumeStream,
    clearError,
    getMessages: () => messages,
    getWatching: () => watching,
    setStatus: (next: ChatStatus) => {
      status = next
      controller.onStatusChange(next)
    },
  }
}

describe("bot background sync report auto-attach", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("attaches to the live report stream via resumeStream and syncs final history", async () => {
    const ctx = setup("ready")
    const report = reportMessage("PR #42 opened")
    const reply = botMessage("Worker opened PR #42.")

    ctx.resumeStream.mockImplementation(() => {
      ctx.setStatus("streaming")
      ctx.setStatus("ready")
      return Promise.resolve()
    })
    ctx.fetchHistory.mockResolvedValue({ messages: [report, reply], replying: null })

    ctx.controller.onReport(report)
    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.getMessages()[0]?.role).toBe("system")
    expect(ctx.resumeStream).toHaveBeenCalledTimes(1)

    await flush()

    expect(ctx.fetchHistory).toHaveBeenCalledWith("local", 1)
    expect(ctx.refreshBots).toHaveBeenCalledWith("local")
    expect(ctx.getMessages()).toHaveLength(2)
    expect(ctx.getMessages()[1]?.role).toBe("assistant")
    expect(ctx.getMessages()[1]?.parts[0]).toEqual({ type: "text", text: "Worker opened PR #42.", state: "done" })
    expect(ctx.getWatching()).toBeNull()
  })

  it("falls back to botHistory when the proactive report turn finishes before subscribe attaches", async () => {
    const ctx = setup("ready")
    const report = reportMessage("Tests green")
    const reply = botMessage("All tests passed.")

    ctx.resumeStream.mockResolvedValue(undefined)
    ctx.fetchHistory.mockResolvedValue({ messages: [report, reply], replying: null })

    ctx.controller.onReport(report)
    await flush()

    expect(ctx.resumeStream).toHaveBeenCalledTimes(1)
    expect(ctx.fetchHistory).toHaveBeenCalledTimes(1)
    expect(ctx.getMessages()).toHaveLength(2)
    expect(ctx.getMessages()[1]?.parts[0]).toEqual({ type: "text", text: "All tests passed.", state: "done" })
  })

  it("queues report attach while another stream is active and attaches once it settles", async () => {
    const ctx = setup("streaming")
    const report = reportMessage("CI failed")
    const reply = botMessage("CI failed; checking logs.")

    ctx.resumeStream.mockImplementation(() => {
      ctx.setStatus("streaming")
      ctx.setStatus("ready")
      return Promise.resolve()
    })
    ctx.fetchHistory.mockResolvedValue({ messages: [report, reply], replying: null })

    ctx.controller.onReport(report)
    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.resumeStream).not.toHaveBeenCalled()

    ctx.setStatus("ready")
    await flush()

    expect(ctx.resumeStream).toHaveBeenCalledTimes(1)
    expect(ctx.fetchHistory).toHaveBeenCalledTimes(1)
    expect(ctx.getMessages()).toHaveLength(2)
    expect(ctx.getMessages()[1]?.parts[0]).toEqual({ type: "text", text: "CI failed; checking logs.", state: "done" })
  })

  it("does not trigger resumeStream for compaction notices", async () => {
    const ctx = setup("ready")
    ctx.controller.onReport(compactionMessage("Compacted 4 messages after inactivity"))
    await flush()

    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.resumeStream).not.toHaveBeenCalled()
    expect(ctx.fetchHistory).not.toHaveBeenCalled()
  })

  it("does not overwrite a newer report if fetchHistory resolves from an earlier generation", async () => {
    const ctx = setup("ready")
    const first = reportMessage("First report", 1000)
    const second = reportMessage("Second report", 2000)
    const secondReply = botMessage("Handled both reports.", 3000)

    const deferred: { resolve: ((value: StoredHistory) => void) | null } = { resolve: null }
    ctx.resumeStream.mockResolvedValue(undefined)
    ctx.fetchHistory
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            deferred.resolve = resolve
          }),
      )
      .mockResolvedValueOnce({ messages: [first, second, secondReply], replying: null })

    ctx.controller.onReport(first)
    await flush()
    ctx.controller.onReport(second)
    deferred.resolve?.({ messages: [first], replying: null })

    await flush()
    await flush()

    expect(ctx.fetchHistory).toHaveBeenCalledTimes(2)
    expect(ctx.getMessages()).toHaveLength(3)
    expect(ctx.getMessages()[1]?.parts[0]).toEqual({ type: "text", text: "Second report", state: "done" })
    expect(ctx.getMessages()[2]?.parts[0]).toEqual({ type: "text", text: "Handled both reports.", state: "done" })
  })

  it("resyncs from the daemon when the place reconnects after losing connection", async () => {
    const ctx = setup("ready")
    const reply = botMessage("Finished while offline.", 4000)
    ctx.fetchHistory.mockResolvedValue({ messages: [reply], replying: null })

    ctx.controller.onPlaceStatusChange("connected")
    await flush()
    expect(ctx.fetchHistory).not.toHaveBeenCalled()

    ctx.controller.onPlaceStatusChange("lost")
    await flush()
    expect(ctx.fetchHistory).not.toHaveBeenCalled()

    ctx.controller.onPlaceStatusChange("connected")
    await flush()
    expect(ctx.fetchHistory).toHaveBeenCalledTimes(1)
    expect(ctx.refreshBots).toHaveBeenCalledWith("local")
    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.getMessages()[0]?.parts[0]).toEqual({
      type: "text",
      text: "Finished while offline.",
      state: "done",
    })
  })

})

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function userMessage(text: string, sentAtMs = 500): StoredMessage {
  return {
    role: "user",
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

function createDomStub() {
  const noop = () => {}
  const FakeIFrame = function FakeIFrame() {}
  const win = {
    event: undefined,
    addEventListener: noop,
    removeEventListener: noop,
    HTMLIFrameElement: FakeIFrame,
  }
  const createNode = () => ({
    nodeType: 1,
    style: {},
    setAttribute: noop,
    removeAttribute: noop,
    addEventListener: noop,
    removeEventListener: noop,
    appendChild: noop,
    removeChild: noop,
    insertBefore: noop,
    childNodes: [] as unknown[],
  })
  const doc = {
    defaultView: win,
    visibilityState: "visible",
    createElement: createNode,
    createTextNode: (value: string) => ({ nodeType: 3, nodeValue: value }),
    createComment: (value: string) => ({ nodeType: 8, nodeValue: value }),
    addEventListener: noop,
    removeEventListener: noop,
  }
  const container = {
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: doc,
    childNodes: [] as unknown[],
    addEventListener: noop,
    removeEventListener: noop,
    appendChild(node: unknown) {
      this.childNodes.push(node)
      return node
    },
    removeChild(node: unknown) {
      return node
    },
    insertBefore(node: unknown) {
      return node
    },
  }
  return { win, doc, container }
}

function mountHistoryProbe() {
  const { win, doc, container } = createDomStub()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)

  const snapshots: Array<LoadedBotHistory | null> = []
  let latest: LoadedBotHistory | null = null

  function Probe({ place, bot, version }: { place: PlaceId; bot: number; version: number }) {
    const result = useBotHistory(place, bot, version)
    snapshots.push(result)
    latest = result
    return null
  }

  const root = createRoot(container as unknown as HTMLElement)
  return {
    snapshots,
    latest: () => latest,
    render: async (place: PlaceId, bot: number, version: number) => {
      await act(async () => {
        root.render(createElement(Probe, { place, bot, version }))
        await Promise.resolve()
      })
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
        await Promise.resolve()
      })
    },
  }
}

describe("useBotHistory stale-while-revalidate cache", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBotHistoryCache()
    chatRevisionStore.set(0)
    vi.mocked(deleteBot).mockResolvedValue(undefined)
    vi.mocked(listBots).mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("returns null while loading on cold cache, then caches and renders resolved history", async () => {
    const pending = deferred<StoredHistory>()
    vi.mocked(botHistory).mockReturnValueOnce(pending.promise)

    const probe = mountHistoryProbe()
    await probe.render("local", 1, 0)

    expect(probe.snapshots[0]).toBeNull()
    expect(probe.latest()).toBeNull()
    expect(botHistory).toHaveBeenCalledWith("local", 1)

    await act(async () => {
      pending.resolve({ messages: [userMessage("Hello Mac"), botMessage("Mac reply")], replying: null })
      await flush()
    })

    expect(probe.latest()).not.toBeNull()
    expect(probe.latest()?.key).toBe("local-1-0")
    expect(probe.latest()?.error).toBeNull()
    expect(probe.latest()?.loaded?.messages).toHaveLength(2)
    expect(getCachedBotHistory("local", 1)?.messages).toHaveLength(2)

    await probe.unmount()
  })

  it("renders warm cache immediately without null flash when switching between places and bots while refreshing in background", async () => {
    const macInitial: StoredHistory = { messages: [botMessage("Mac history")], replying: null }
    const vpsInitial: StoredHistory = { messages: [botMessage("VPS history")], replying: null }
    const macFresh = deferred<StoredHistory>()
    const vpsSecond = deferred<StoredHistory>()

    vi.mocked(botHistory)
      .mockResolvedValueOnce(macInitial)
      .mockResolvedValueOnce(vpsInitial)
      .mockReturnValueOnce(macFresh.promise)
      .mockReturnValueOnce(vpsSecond.promise)

    const probe = mountHistoryProbe()
    await probe.render("local", 1, 0)
    await act(async () => {
      await flush()
    })
    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({ type: "text", text: "Mac history", state: "done" })

    await probe.render("host", 1, 0)
    await act(async () => {
      await flush()
    })
    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({ type: "text", text: "VPS history", state: "done" })

    const beforeSwitchCount = probe.snapshots.length
    await probe.render("local", 1, 0)
    const switchSnapshots = probe.snapshots.slice(beforeSwitchCount)
    expect(switchSnapshots.length).toBeGreaterThan(0)
    expect(switchSnapshots.every((entry) => entry !== null && entry.loaded !== null)).toBe(true)
    expect(switchSnapshots[0]?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Mac history",
      state: "done",
    })

    await act(async () => {
      macFresh.resolve({
        messages: [botMessage("Mac history"), botMessage("Mac updated reply")],
        replying: null,
      })
      await flush()
    })

    expect(probe.latest()?.loaded?.messages).toHaveLength(2)
    expect(probe.latest()?.loaded?.messages[1]?.parts[0]).toEqual({
      type: "text",
      text: "Mac updated reply",
      state: "done",
    })

    const beforeHostSwitchCount = probe.snapshots.length
    await probe.render("host", 1, 0)
    const hostSwitchSnapshots = probe.snapshots.slice(beforeHostSwitchCount)
    expect(hostSwitchSnapshots[0]?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "VPS history",
      state: "done",
    })

    await act(async () => {
      vpsSecond.resolve(vpsInitial)
      await flush()
    })

    await probe.unmount()
  })

  it("ignores stale out-of-order IPC responses across rapid switches", async () => {
    const firstMac = deferred<StoredHistory>()
    const firstVps = deferred<StoredHistory>()
    const secondMac = deferred<StoredHistory>()

    vi.mocked(botHistory)
      .mockReturnValueOnce(firstMac.promise)
      .mockReturnValueOnce(firstVps.promise)
      .mockReturnValueOnce(secondMac.promise)

    const probe = mountHistoryProbe()
    await probe.render("local", 1, 0)
    await probe.render("host", 2, 0)
    await probe.render("local", 1, 0)

    await act(async () => {
      secondMac.resolve({ messages: [botMessage("Newest Mac message")], replying: null })
      await flush()
    })
    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Newest Mac message",
      state: "done",
    })

    await act(async () => {
      firstVps.resolve({ messages: [botMessage("Stale VPS message")], replying: null })
      firstMac.resolve({ messages: [botMessage("Stale Mac message")], replying: null })
      await flush()
    })

    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Newest Mac message",
      state: "done",
    })
    expect(getCachedBotHistory("host", 2)).toBeNull()

    await probe.unmount()
  })

  it("keeps cached content visible when background refresh rejects", async () => {
    setCachedBotHistory("host", 5, historyToUi({ messages: [botMessage("Cached VPS reply")], replying: null }))
    const failedRefresh = deferred<StoredHistory>()
    vi.mocked(botHistory).mockReturnValueOnce(failedRefresh.promise)

    const probe = mountHistoryProbe()
    await probe.render("host", 5, 0)

    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Cached VPS reply",
      state: "done",
    })
    expect(probe.latest()?.error).toBeNull()

    await act(async () => {
      failedRefresh.reject(new Error("QUIC timeout"))
      await flush()
    })

    expect(probe.latest()?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Cached VPS reply",
      state: "done",
    })
    expect(probe.latest()?.error).toContain("QUIC timeout")

    await probe.unmount()
  })

  it("refreshes and updates cache on chatRevisionStore version bump without null flash", async () => {
    setCachedBotHistory("local", 3, historyToUi({ messages: [botMessage("Before task run")], replying: null }))
    const initialRefresh = deferred<StoredHistory>()
    const bumpedRefresh = deferred<StoredHistory>()
    vi.mocked(botHistory)
      .mockReturnValueOnce(initialRefresh.promise)
      .mockReturnValueOnce(bumpedRefresh.promise)

    const probe = mountHistoryProbe()
    await probe.render("local", 3, 0)
    await act(async () => {
      initialRefresh.resolve({ messages: [botMessage("Before task run")], replying: null })
      await flush()
    })

    const beforeBumpCount = probe.snapshots.length
    await probe.render("local", 3, 1)
    const bumpSnapshots = probe.snapshots.slice(beforeBumpCount)
    expect(bumpSnapshots[0]?.key).toBe("local-3-1")
    expect(bumpSnapshots[0]?.loaded?.messages[0]?.parts[0]).toEqual({
      type: "text",
      text: "Before task run",
      state: "done",
    })

    await act(async () => {
      bumpedRefresh.resolve({
        messages: [botMessage("Before task run"), userMessage("Automated task prompt")],
        replying: [{ type: "text", text: "Running task..." }],
      })
      await flush()
    })

    expect(probe.latest()?.loaded?.messages).toHaveLength(2)
    expect(probe.latest()?.loaded?.replying).not.toBeNull()
    expect(getCachedBotHistory("local", 3)?.messages).toHaveLength(2)

    await probe.unmount()
  })

  it("clears cache entries on removeBot, keepPlaces, and updates warm cache on dispatchBotReport", async () => {
    setCachedBotHistory("local", 1, historyToUi({ messages: [botMessage("Local 1")], replying: null }))
    setCachedBotHistory("host", 1, historyToUi({ messages: [botMessage("Host 1")], replying: null }))

    dispatchBotReport({
      place: "local",
      bot: 1,
      message: reportMessage("Worker report"),
    })
    expect(getCachedBotHistory("local", 1)?.messages).toHaveLength(2)

    dispatchBotReport({
      place: "local",
      bot: 99,
      message: reportMessage("Cold bot report"),
    })
    expect(getCachedBotHistory("local", 99)).toBeNull()

    await removeBot("local", 1)
    expect(getCachedBotHistory("local", 1)).toBeNull()
    expect(getCachedBotHistory("host", 1)).not.toBeNull()

    keepPlaces(["local"])
    expect(getCachedBotHistory("host", 1)).toBeNull()
  })

  it("syncs updated history prop into useChat when idle and avoids clobbering active streams", async () => {
    const { win, doc, container } = createDomStub()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("window", win)
    vi.stubGlobal("document", doc)

    let currentMessages: BotUIMessage[] = historyToUi({ messages: [botMessage("Initial")], replying: null }).messages
    const setMessages = vi.fn((update: BotUIMessage[] | ((prev: BotUIMessage[]) => BotUIMessage[])) => {
      currentMessages = typeof update === "function" ? update(currentMessages) : update
    })
    const resumeStream = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const clearError = vi.fn<() => void>()

    function SyncProbe({
      status,
      messages,
      history,
    }: {
      status: ChatStatus
      messages: BotUIMessage[]
      history: BotUIMessage[]
    }) {
      useBotBackgroundSync({
        place: "local",
        bot: 7,
        status,
        messages,
        history,
        initialReplying: null,
        setMessages,
        resumeStream,
        stop,
        clearError,
      })
      return null
    }

    const root = createRoot(container as unknown as HTMLElement)
    const renderSync = async (status: ChatStatus, messages: BotUIMessage[], history: BotUIMessage[]) => {
      await act(async () => {
        root.render(createElement(SyncProbe, { status, messages, history }))
        await Promise.resolve()
      })
    }

    const initialHistory = currentMessages
    await renderSync("ready", initialHistory, initialHistory)
    expect(setMessages).not.toHaveBeenCalled()

    const refreshedHistory = historyToUi({
      messages: [botMessage("Initial"), botMessage("Refreshed")],
      replying: null,
    }).messages
    await renderSync("ready", initialHistory, refreshedHistory)
    expect(setMessages).toHaveBeenCalledWith(refreshedHistory)

    setMessages.mockClear()
    const streamingMessages = historyToUi({
      messages: [botMessage("Initial"), userMessage("Live prompt"), botMessage("Partial")],
      replying: null,
    }).messages
    const staleHistory = historyToUi({ messages: [botMessage("Older")], replying: null }).messages
    await renderSync("streaming", streamingMessages, staleHistory)
    expect(setMessages).not.toHaveBeenCalled()

    await renderSync("ready", streamingMessages, staleHistory)
    expect(getCachedBotHistory("local", 7)?.messages).toHaveLength(3)

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })
  })
})

describe("eager background preload of bot chats", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBotPreloadQueue()
    resetBotHistoryCache()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null })
  })

  afterEach(() => {
    resetBotPreloadQueue()
    resetBotHistoryCache()
    vi.unstubAllGlobals()
  })

  it("eagerly preloads listed bots with bounded concurrency and paints immediately on first enter", async () => {
    const pendingByBot = new Map<number, ReturnType<typeof deferred<StoredHistory>>>()
    let activeCalls = 0
    let maxConcurrent = 0

    vi.mocked(botHistory).mockImplementation((_place, botId) => {
      activeCalls += 1
      maxConcurrent = Math.max(maxConcurrent, activeCalls)
      const entry = deferred<StoredHistory>()
      pendingByBot.set(botId, entry)
      return entry.promise.finally(() => {
        activeCalls -= 1
      })
    })

    const stopPreload = startBotHistoryPreload()
    const makeTestBot = (id: number) => ({
      id,
      spec: {
        name: `Bot ${String(id)}`,
        avatar: { shape: "circle", color: "#ff6a1a" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        turn_reminder: "",
      },
    })

    botsStore.set(
      new Map([
        [
          "local",
          {
            bots: [1, 2, 3, 4, 5].map((id) => ({ bot: makeTestBot(id), replying: false })),
            providers: null,
            error: null,
            providersError: null,
          },
        ],
      ]),
    )

    expect(maxConcurrent).toBeLessThanOrEqual(PRELOAD_CONCURRENCY)
    expect(botHistory).toHaveBeenCalledTimes(PRELOAD_CONCURRENCY)

    for (let id = 1; id <= 5; id += 1) {
      await vi.waitFor(() => {
        expect(pendingByBot.has(id)).toBe(true)
      })
      pendingByBot.get(id)?.resolve({
        messages: [userMessage(`Prompt ${String(id)}`), botMessage(`Preloaded reply ${String(id)}`)],
        replying: null,
      })
      await flush()
    }

    expect(maxConcurrent).toBe(PRELOAD_CONCURRENCY)
    expect(getCachedBotHistory("local", 4)?.messages).toHaveLength(2)

    const secondFetch = deferred<StoredHistory>()
    vi.mocked(botHistory).mockReturnValueOnce(secondFetch.promise)
    const probe = mountHistoryProbe()
    await probe.render("local", 4, 0)

    expect(probe.snapshots[0]).not.toBeNull()
    expect(probe.snapshots[0]?.loaded?.messages[1]?.parts[0]).toEqual({
      type: "text",
      text: "Preloaded reply 4",
      state: "done",
    })

    await act(async () => {
      secondFetch.resolve({
        messages: [userMessage("Prompt 4"), botMessage("Preloaded reply 4")],
        replying: null,
      })
      await flush()
    })

    await probe.unmount()
    stopPreload()
  })

  it("refreshes cached history in background when an unfocused bot finishes replying", async () => {
    const stopPreload = startBotHistoryPreload()
    const bot = {
      id: 9,
      spec: {
        name: "WorkerBot",
        avatar: { shape: "circle", color: "#38bdf8" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        turn_reminder: "",
      },
    }

    vi.mocked(botHistory).mockResolvedValueOnce({
      messages: [userMessage("Check build")],
      replying: [{ type: "text", text: "Working..." }],
    })
    botsStore.set(
      new Map([
        ["local", { bots: [{ bot, replying: true }], providers: null, error: null, providersError: null }],
      ]),
    )
    await flush()
    expect(getCachedBotHistory("local", 9)?.replying).not.toBeNull()

    vi.mocked(botHistory).mockResolvedValueOnce({
      messages: [userMessage("Check build"), botMessage("Build succeeded!")],
      replying: null,
    })
    botsStore.set(
      new Map([
        ["local", { bots: [{ bot, replying: false }], providers: null, error: null, providersError: null }],
      ]),
    )
    await flush()

    const cached = getCachedBotHistory("local", 9)
    expect(cached?.replying).toBeNull()
    expect(cached?.messages).toHaveLength(2)
    expect(cached?.messages[1]?.parts[0]).toEqual({
      type: "text",
      text: "Build succeeded!",
      state: "done",
    })

    stopPreload()
  })
})