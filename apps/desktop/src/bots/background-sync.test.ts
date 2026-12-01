import type { ChatStatus } from "ai"
import { beforeEach, describe, expect, it, vi } from "vitest"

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

import { createBotSyncController, type BotSyncActions } from "./background-sync"
import type { BotUIMessage } from "./chunks"
import type { StoredHistory, StoredMessage } from "./ipc"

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