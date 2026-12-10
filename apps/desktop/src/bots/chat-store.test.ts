import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  botHistory: vi.fn(),
  sendToBot: vi.fn(),
  subscribeBot: vi.fn(),
  stopBot: vi.fn(),
  refreshBot: vi.fn(),
}))

vi.mock("./ipc", () => ({
  ...mocks,
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { attachChat, chatsStore, loadChat, receiveReport, sendChat, takeSilentTurn } from "./chat-store"
import { botsStore } from "./store"
import type { ChunkDto, HistoryDto } from "./ipc"

type OnChunk = (chunk: ChunkDto) => void

const EMPTY: HistoryDto = { messages: [], replying: null }

function chat() {
  return chatsStore.get().get("host:1")
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe("bot chat store", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatsStore.set(new Map())
    botsStore.set(new Map())
    takeSilentTurn("host", 1)
    mocks.botHistory.mockResolvedValue(EMPTY)
  })

  it("streams a sent message live and reloads the stored history when the reply finishes", async () => {
    let emit: OnChunk = () => {}
    mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
      emit = onChunk
      return Promise.resolve()
    })
    await loadChat("host", 1)
    await sendChat("host", 1, { text: "Hi", images: [], videos: [], files: [] })

    expect(mocks.sendToBot).toHaveBeenCalledWith("host", 1, { text: "Hi", images: [], videos: [], files: [] }, expect.any(Function))
    expect(chat()?.messages.at(-1)).toMatchObject({ role: "user", parts: [{ type: "text", text: "Hi" }] })
    expect(chat()?.status).toBe("sending")

    emit({ type: "text", delta: "Hel" })
    emit({ type: "text", delta: "lo" })
    expect(chat()?.status).toBe("streaming")
    expect(chat()?.live).toEqual([{ type: "text", text: "Hello" }])

    const stored: HistoryDto = {
      messages: [
        { role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1 },
        { role: "assistant", parts: [{ type: "text", text: "Hello" }], sentAtMs: 2 },
      ],
      replying: null,
    }
    mocks.botHistory.mockResolvedValue(stored)
    emit({ type: "finished" })
    await flush()
    expect(chat()).toMatchObject({ status: "idle", live: null, error: null })
    expect(chat()?.messages).toEqual(stored.messages)
  })

  it("rolls back the optimistic message and shows the error when sending fails", async () => {
    mocks.sendToBot.mockRejectedValue("the agent is still replying")
    await loadChat("host", 1)
    await expect(sendChat("host", 1, { text: "Hi", images: [], videos: [], files: [] })).rejects.toBe("the agent is still replying")
    expect(chat()?.messages).toEqual([])
    expect(chat()?.error).toBe("Could not send: the agent is still replying")
    expect(chat()?.status).toBe("idle")
    expect(takeSilentTurn("host", 1)).toBe(true)
  })

  it("keeps a delivered message and settles with the error when the stream breaks mid-reply", async () => {
    mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
      onChunk({ type: "text", delta: "Half" })
      return Promise.reject(new Error("the daemon closed the reply"))
    })
    mocks.botHistory.mockResolvedValue({ messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1 }], replying: null })
    await loadChat("host", 1)
    await sendChat("host", 1, { text: "Hi", images: [], videos: [], files: [] })
    await flush()
    expect(chat()).toMatchObject({ status: "idle", live: null, error: "Error: the daemon closed the reply" })
    expect(chat()?.messages).toHaveLength(1)
  })

  it("keeps a report that lands while the first history load is in flight", async () => {
    let resolve: (history: HistoryDto) => void = () => {}
    mocks.botHistory.mockReturnValue(new Promise<HistoryDto>((done) => { resolve = done }))
    const loading = loadChat("host", 1)
    receiveReport({ place: "host", bot: 1, message: { role: "system", parts: [{ type: "text", text: "late" }], sentAtMs: 50, kind: "agent-report" } })
    resolve({ messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 10 }], replying: null })
    await loading
    expect(chat()?.messages.map((message) => message.sentAtMs)).toEqual([10, 50])
  })

  it("attaches to a reply already running and goes idle when nothing streams", async () => {
    mocks.botHistory.mockResolvedValue({ messages: [], replying: [{ type: "text", text: "partial" }] })
    let emit: OnChunk = () => {}
    mocks.subscribeBot.mockImplementation((_place: string, _bot: number, onChunk: OnChunk) => {
      emit = onChunk
      return Promise.resolve(true)
    })
    await loadChat("host", 1)
    expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)
    emit({ type: "text", delta: "partial and more" })
    expect(chat()?.live).toEqual([{ type: "text", text: "partial and more" }])
    mocks.botHistory.mockResolvedValue(EMPTY)
    emit({ type: "failed", message: "turn cancelled" })
    await flush()
    expect(chat()).toMatchObject({ status: "idle", live: null, error: "turn cancelled" })

    mocks.subscribeBot.mockResolvedValue(false)
    await attachChat("host", 1)
    await flush()
    expect(chat()?.status).toBe("idle")
  })

  it("appends background reports to a loaded chat once and marks the next reply internal", async () => {
    await loadChat("host", 1)
    const report = {
      place: "host",
      bot: 1,
      message: { role: "system" as const, parts: [{ type: "text" as const, text: "Tests green" }], sentAtMs: 9, kind: "agent-report" as const },
    }
    receiveReport(report)
    receiveReport(report)
    expect(chat()?.messages).toHaveLength(1)
    expect(takeSilentTurn("host", 1)).toBe(true)
    expect(takeSilentTurn("host", 1)).toBe(false)

    receiveReport({ ...report, message: { ...report.message, sentAtMs: 10, kind: "compaction" as const } })
    expect(takeSilentTurn("host", 1)).toBe(false)
  })

  it("does not silence an owner reply when a report lands while the agent is already replying", () => {
    botsStore.set(new Map([["host", { bots: [{ bot: { id: 1, spec: { name: "A", avatar: { shape: "star", color: "#fff" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" } }, replying: true }], providers: null, error: null, providersError: null }]]))
    receiveReport({ place: "host", bot: 1, message: { role: "system", parts: [{ type: "text", text: "done" }], sentAtMs: 11, kind: "agent-report" } })
    expect(takeSilentTurn("host", 1)).toBe(false)
  })
})
