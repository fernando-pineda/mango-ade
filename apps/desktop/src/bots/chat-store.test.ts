import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  botHistory: vi.fn(),
  sendToBot: vi.fn(),
  subscribeBot: vi.fn(),
  stopBot: vi.fn(),
  clearBot: vi.fn(),
  queueBotMessage: vi.fn(),
  unqueueBotMessage: vi.fn(),
  steerQueuedBotMessage: vi.fn(),
  editBotMessage: vi.fn(),
}))

vi.mock("./ipc", () => ({
  ...mocks,
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { attachChat, chatsStore, editChatMessage, forgetChat, loadChat, queueChat, receiveReport, resumeChat, sendChat, steerQueuedChat, unqueueChat, watchChat } from "./chat-store"
import { botActivityStore, botsStore, subscribeBotNotices, type BotNotice } from "./store"
import type { ChunkDto, HistoryDto } from "./ipc"

type OnChunk = (chunk: ChunkDto) => void

const EMPTY: HistoryDto = { messages: [], replying: null, queue: [], side: [] }

function chat() {
  return chatsStore.get().get("host:1")
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

function listedReplying(replying: boolean) {
  botsStore.set(new Map([["host", { bots: [{ bot: { id: 1, spec: { name: "A", avatar: { shape: "star", color: "#fff" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" } }, replying }], providers: null, error: null, providersError: null }]]))
}

describe("bot chat store", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatsStore.set(new Map())
    botsStore.set(new Map())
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
      queue: [],
      side: [],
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
  })

  it("keeps a delivered message and settles with the error when the stream breaks mid-reply", async () => {
    mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
      onChunk({ type: "text", delta: "Half" })
      return Promise.reject(new Error("the daemon closed the reply"))
    })
    mocks.botHistory.mockResolvedValue({ messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1 }], replying: null, queue: [], side: [] })
    await loadChat("host", 1)
    await sendChat("host", 1, { text: "Hi", images: [], videos: [], files: [] })
    await flush()
    expect(chat()).toMatchObject({ status: "idle", live: null, error: "Error: the daemon closed the reply" })
    expect(chat()?.messages).toHaveLength(1)
  })

  describe("when the connection drops after the daemon accepted the message", () => {
    const hi = { text: "Hi", images: [], videos: [], files: [] }
    const accepted: HistoryDto = { messages: [{ id: 1, role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1 }], replying: null, queue: [], side: [] }

    function dropWith(chunks: readonly ChunkDto[]) {
      mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
        for (const chunk of chunks) onChunk(chunk)
        onChunk({ type: "disconnected" })
        return Promise.resolve()
      })
    }

    it("keeps the sent message and shows the finished reply without an error when it drops before the first chunk", async () => {
      dropWith([])
      const reply: HistoryDto = { messages: [...accepted.messages, { id: 2, role: "assistant", parts: [{ type: "text", text: "Done" }], sentAtMs: 2 }], replying: null, queue: [], side: [] }
      await loadChat("host", 1)
      mocks.botHistory.mockResolvedValue(reply)
      await sendChat("host", 1, hi)
      await flush()
      expect(chat()).toMatchObject({ status: "idle", live: null, error: null })
      expect(chat()?.messages).toEqual(reply.messages)
    })

    it("re-attaches to the reply that is still running when it drops mid-reply", async () => {
      dropWith([{ type: "text", delta: "Half" }])
      mocks.subscribeBot.mockResolvedValue(true)
      await loadChat("host", 1)
      mocks.botHistory.mockResolvedValue({ ...accepted, replying: [{ type: "text", text: "Half and more" }] })
      await sendChat("host", 1, hi)
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)
      expect(chat()).toMatchObject({ status: "streaming", error: null })
      expect(chat()?.messages).toEqual(accepted.messages)
    })

    it("keeps the sent message without an error while the history is out of reach and reloads it once the place is back", async () => {
      dropWith([{ type: "text", delta: "Half" }])
      await loadChat("host", 1)
      mocks.botHistory.mockRejectedValue("transport failed: connection lost")
      await sendChat("host", 1, hi)
      await flush()
      expect(chat()).toMatchObject({ status: "idle", live: null, error: null })
      expect(chat()?.messages).toMatchObject([{ role: "user", parts: [{ type: "text", text: "Hi" }] }])

      expect(chat()?.stale).toBe(true)

      mocks.botHistory.mockRejectedValue("transport failed: connection lost")
      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(3)
      expect(chat()).toMatchObject({ status: "idle", error: null, stale: true })
      expect(chat()?.messages).toMatchObject([{ role: "user", parts: [{ type: "text", text: "Hi" }] }])

      mocks.botHistory.mockResolvedValue(accepted)
      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(4)
      expect(chat()).toMatchObject({ status: "idle", error: null, stale: false })
      expect(chat()?.messages).toEqual(accepted.messages)

      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(4)

      receiveReport({ type: "message", place: "host", bot: 1, message: { role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 9 } })
      expect(chat()?.messages).toHaveLength(2)
    })

    async function staleChat() {
      dropWith([])
      await loadChat("host", 1)
      mocks.botHistory.mockRejectedValue("transport failed: connection lost")
      await sendChat("host", 1, hi)
      await flush()
      expect(chat()?.stale).toBe(true)
      mocks.botHistory.mockClear()
    }

    it("loads the history once for resumes that arrive together", async () => {
      await staleChat()
      mocks.botHistory.mockResolvedValue(accepted)
      resumeChat("host", 1)
      resumeChat("host", 1)
      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(1)
      expect(chat()).toMatchObject({ stale: false, error: null })
    })

    it("leaves a reply that is streaming alone", async () => {
      await staleChat()
      mocks.subscribeBot.mockResolvedValue(true)
      mocks.botHistory.mockResolvedValue({ ...accepted, replying: [] })
      await attachChat("host", 1)
      mocks.botHistory.mockClear()
      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).not.toHaveBeenCalled()
      expect(chat()?.status).toBe("streaming")
    })

    it("drops a resume that a newer load or reply overtakes", async () => {
      await staleChat()
      let resolve: (history: HistoryDto) => void = () => {}
      mocks.botHistory.mockReturnValueOnce(new Promise<HistoryDto>((done) => { resolve = done }))
      resumeChat("host", 1)
      mocks.botHistory.mockResolvedValue({ ...accepted, replying: [] })
      mocks.subscribeBot.mockResolvedValue(true)
      await attachChat("host", 1)
      resolve({ messages: [], replying: null, queue: [], side: [] })
      await flush()
      expect(chat()).toMatchObject({ status: "streaming" })
      expect(chat()?.messages).toEqual(accepted.messages)
    })

    it("does not reload a chat that is not stale", async () => {
      await loadChat("host", 1)
      resumeChat("host", 1)
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(1)
    })

    it("reloads the history when it drops while attached to a running reply", async () => {
      mocks.botHistory.mockResolvedValue({ ...EMPTY, replying: [{ type: "text", text: "Half" }] })
      let emit: OnChunk = () => {}
      mocks.subscribeBot.mockImplementation((_place: string, _bot: number, onChunk: OnChunk) => {
        emit = onChunk
        return Promise.resolve(true)
      })
      await loadChat("host", 1)
      mocks.botHistory.mockResolvedValue({ messages: [{ id: 2, role: "assistant", parts: [{ type: "text", text: "Done" }], sentAtMs: 2 }], replying: null, queue: [], side: [] })
      emit({ type: "disconnected" })
      await flush()
      expect(chat()).toMatchObject({ status: "idle", live: null, error: null, stale: false })
      expect(chat()?.messages).toMatchObject([{ role: "assistant" }])
    })

    it("does not roll back an edit either", async () => {
      mocks.botHistory.mockResolvedValue({ messages: [{ id: 1, role: "user", parts: [{ type: "text", text: "first" }], sentAtMs: 1 }], replying: null, queue: [], side: [] })
      mocks.editBotMessage.mockImplementation((_place: string, _bot: number, _id: number, _text: string, onChunk: OnChunk) => {
        onChunk({ type: "disconnected" })
        return Promise.resolve()
      })
      await loadChat("host", 1)
      mocks.botHistory.mockResolvedValue({ messages: [{ id: 1, role: "user", parts: [{ type: "text", text: "edited" }], sentAtMs: 3 }], replying: null, queue: [], side: [] })
      await editChatMessage("host", 1, 1, "edited")
      await flush()
      expect(chat()).toMatchObject({ status: "idle", error: null })
      expect(chat()?.messages).toMatchObject([{ parts: [{ type: "text", text: "edited" }] }])
    })

    it("still reports a failure the agent itself raised", async () => {
      mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
        onChunk({ type: "failed", message: "the agent crashed" })
        return Promise.resolve()
      })
      await loadChat("host", 1)
      mocks.botHistory.mockResolvedValue(accepted)
      await sendChat("host", 1, hi)
      await flush()
      expect(chat()).toMatchObject({ status: "idle", error: "the agent crashed" })
    })
  })

  it("keeps a report that lands while the first history load is in flight", async () => {
    let resolve: (history: HistoryDto) => void = () => {}
    mocks.botHistory.mockReturnValue(new Promise<HistoryDto>((done) => { resolve = done }))
    const loading = loadChat("host", 1)
    receiveReport({ place: "host", bot: 1, message: { role: "system", parts: [{ type: "text", text: "late" }], sentAtMs: 50, kind: "agent-report" } })
    resolve({ messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 10 }], replying: null, queue: [], side: [] })
    await loading
    expect(chat()?.messages.map((message) => message.sentAtMs)).toEqual([10, 50])
  })

  it("attaches to a reply already running and goes idle when nothing streams", async () => {
    mocks.botHistory.mockResolvedValue({ messages: [], replying: [{ type: "text", text: "partial" }], queue: [], side: [] })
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

  it("appends background reports to a loaded chat once", async () => {
    await loadChat("host", 1)
    const report = {
      place: "host",
      bot: 1,
      message: { role: "system" as const, parts: [{ type: "text" as const, text: "Tests green" }], sentAtMs: 9, kind: "agent-report" as const },
    }
    receiveReport(report)
    receiveReport(report)
    expect(chat()?.messages).toHaveLength(1)
  })

  it("keeps the last ten messages before a compaction notice the moment it arrives and the message being sent", async () => {
    mocks.sendToBot.mockImplementation(() => new Promise(() => {}))
    mocks.botHistory.mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "old question" }], sentAtMs: 1 },
        { role: "assistant", parts: [{ type: "text", text: "old answer" }], sentAtMs: 2 },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    await loadChat("host", 1)
    expect(chat()?.messages).toHaveLength(2)
    const notice = { role: "system" as const, parts: [{ type: "text" as const, text: "Fresh session: Owner: old question" }], sentAtMs: 30, kind: "compaction" as const }

    const [question, answer] = chat()?.messages ?? []
    receiveReport({ place: "host", bot: 1, message: notice })
    expect(chat()?.messages).toEqual([question, answer, notice])

    void sendChat("host", 1, { text: "Next", images: [], videos: [], files: [] })
    const sent = chat()?.messages.at(-1)
    expect(sent).toMatchObject({ role: "user" })
    const second = { ...notice, sentAtMs: 31, parts: [{ type: "text" as const, text: "Fresh session: Owner: Next" }] }
    receiveReport({ place: "host", bot: 1, message: second })
    expect(chat()?.messages).toEqual([question, answer, notice, second, sent])

    const synced = { role: "user" as const, parts: [{ type: "text" as const, text: "Next" }], sentAtMs: 32 }
    receiveReport({ type: "message", place: "host", bot: 1, message: synced })
    receiveReport({ place: "host", bot: 1, message: second })
    expect(chat()?.messages).toEqual([question, answer, notice, second, synced])
  })

  it("wipes every message at a clear notice the moment it arrives and keeps the message being sent", async () => {
    mocks.sendToBot.mockImplementation(() => new Promise(() => {}))
    mocks.botHistory.mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "old question" }], sentAtMs: 1 },
        { role: "assistant", parts: [{ type: "text", text: "old answer" }], sentAtMs: 2 },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    await loadChat("host", 1)
    const cleared = { role: "system" as const, parts: [{ type: "text" as const, text: "Session cleared" }], sentAtMs: 30, kind: "clear" as const }

    receiveReport({ place: "host", bot: 1, message: cleared })
    expect(chat()?.messages).toEqual([cleared])

    void sendChat("host", 1, { text: "Next", images: [], videos: [], files: [] })
    const sent = chat()?.messages.at(-1)
    const again = { ...cleared, sentAtMs: 31 }
    receiveReport({ place: "host", bot: 1, message: again })
    expect(chat()?.messages).toEqual([again, sent])
  })

  it("shows the history from the latest clear and the ten messages before the latest compaction when it loads or settles", async () => {
    const notice = { role: "system" as const, parts: [{ type: "text" as const, text: "Fresh session: x" }], sentAtMs: 10, kind: "compaction" as const }
    const after = { role: "user" as const, parts: [{ type: "text" as const, text: "after" }], sentAtMs: 11 }
    mocks.botHistory.mockResolvedValue({
      messages: [{ role: "user", parts: [{ type: "text", text: "before" }], sentAtMs: 1 }, notice, after],
      replying: null,
      queue: [],
      side: [],
    })
    await loadChat("host", 1)
    expect(chat()?.messages).toEqual([
      { role: "user", parts: [{ type: "text", text: "before" }], sentAtMs: 1 },
      notice,
      after,
    ])

    let emit: OnChunk = () => {}
    mocks.sendToBot.mockImplementation((_place: string, _bot: number, _outgoing: unknown, onChunk: OnChunk) => {
      emit = onChunk
      return Promise.resolve()
    })
    await sendChat("host", 1, { text: "More", images: [], videos: [], files: [] })
    const reply = { role: "assistant" as const, parts: [{ type: "text" as const, text: "Done" }], sentAtMs: 13 }
    mocks.botHistory.mockResolvedValue({
      messages: [{ role: "user", parts: [{ type: "text", text: "before" }], sentAtMs: 1 }, notice, after, { role: "user", parts: [{ type: "text", text: "More" }], sentAtMs: 12 }, reply],
      replying: null,
      queue: [],
      side: [],
    })
    emit({ type: "finished" })
    await flush()
    expect(chat()?.messages.map((message) => message.sentAtMs)).toEqual([1, 10, 11, 12, 13])
  })

  it("publishes the daemon owner notification to its listeners", () => {
    const received: BotNotice[] = []
    const stop = subscribeBotNotices((notice) => received.push(notice))
    receiveReport({ type: "notified", place: "host", bot: 1, outcome: "finished", detail: "PR opened" })
    receiveReport({ type: "turn", place: "host", bot: 1, replying: false })
    stop()
    receiveReport({ type: "notified", place: "host", bot: 1, outcome: "failed", detail: "boom" })
    expect(received).toEqual([{ place: "host", bot: 1, outcome: "finished", detail: "PR opened" }])
  })

  it("replaces its own optimistic message with the synced copy instead of showing it twice", async () => {
    mocks.sendToBot.mockImplementation(() => new Promise(() => {}))
    await loadChat("host", 1)
    void sendChat("host", 1, { text: "Ship it", images: [], videos: [], files: [] })
    const synced = { role: "user" as const, parts: [{ type: "text" as const, text: "Ship it" }], sentAtMs: 42 }
    receiveReport({ type: "message", place: "host", bot: 1, message: synced })
    expect(chat()?.messages).toEqual([synced])
    receiveReport({ type: "message", place: "host", bot: 1, message: { role: "assistant", parts: [{ type: "text", text: "On it" }], sentAtMs: 43 } })
    expect(chat()?.messages).toEqual([synced])
  })

  it("shows messages another device sent and the reply it got while this chat is idle", async () => {
    await loadChat("host", 1)
    const asked = { role: "user" as const, parts: [{ type: "text" as const, text: "From the phone" }], sentAtMs: 5 }
    const answered = { role: "assistant" as const, parts: [{ type: "text" as const, text: "Done" }], sentAtMs: 6 }
    receiveReport({ type: "message", place: "host", bot: 1, message: asked })
    receiveReport({ type: "message", place: "host", bot: 1, message: answered })
    receiveReport({ type: "message", place: "host", bot: 1, message: answered })
    expect(chat()?.messages).toEqual([asked, answered])
    receiveReport({ type: "message", place: "host", bot: 2, message: asked })
    expect(chatsStore.get().has("host:2")).toBe(false)
  })

  it("follows turn starts and ends from any device and records the finished turn as activity", () => {
    listedReplying(false)
    botActivityStore.set({})
    receiveReport({ type: "turn", place: "host", bot: 1, replying: true })
    expect(botsStore.get().get("host")?.bots[0]?.replying).toBe(true)
    receiveReport({ type: "turn", place: "host", bot: 1, replying: false })
    expect(botsStore.get().get("host")?.bots[0]?.replying).toBe(false)
    expect(botActivityStore.get()["host:1"]).toBeGreaterThan(0)
  })

  it("keeps the queue from the history and from live queue updates", async () => {
    const waiting = { id: 3, text: "after this", attachments: [], queuedAtMs: 1 }
    mocks.botHistory.mockResolvedValue({ ...EMPTY, queue: [waiting] })
    await loadChat("host", 1)
    expect(chat()?.queue).toEqual([waiting])
    receiveReport({ type: "queue", place: "host", bot: 1, queue: [] })
    expect(chat()?.queue).toEqual([])
  })

  it("shows side replies that land while the main reply streams without touching the live reply", async () => {
    const pending = { id: 7, text: "how is it going?", attachments: [], queuedAtMs: 30 }
    mocks.botHistory.mockResolvedValue({ ...EMPTY, side: [pending] })
    await loadChat("host", 1)
    expect(chat()?.side).toEqual([pending])
    mocks.subscribeBot.mockResolvedValue(true)
    mocks.botHistory.mockResolvedValue({ ...EMPTY, replying: [], side: [pending] })
    await attachChat("host", 1)
    const emit = mocks.subscribeBot.mock.calls[0]?.[2] as OnChunk
    emit({ type: "text", delta: "Working on the hero" })
    const live = chat()?.live
    receiveReport({ type: "side", place: "host", bot: 1, pending: [pending, { ...pending, id: 8, queuedAtMs: 31 }] })
    expect(chat()?.side.map((item) => item.id)).toEqual([7, 8])
    const asked = { id: 4, role: "user" as const, parts: [{ type: "text" as const, text: "how is it going?" }], sentAtMs: 30, side: true }
    const answered = { id: 5, role: "assistant" as const, parts: [{ type: "text" as const, text: "Hero is half done." }], sentAtMs: 32, side: true }
    receiveReport({ type: "message", place: "host", bot: 1, message: asked })
    receiveReport({ type: "message", place: "host", bot: 1, message: answered })
    receiveReport({ type: "message", place: "host", bot: 1, message: { id: 6, role: "assistant", parts: [{ type: "text", text: "Main reply" }], sentAtMs: 33 } })
    expect(chat()?.messages).toEqual([asked, answered])
    expect(chat()?.side.map((item) => item.id)).toEqual([8])
    expect(chat()?.live).toBe(live)
    expect(chat()?.status).toBe("streaming")
    receiveReport({ type: "side", place: "host", bot: 1, pending: [] })
    expect(chat()?.side).toEqual([])
  })

  it("settles only the answered pending side question when two share a timestamp, also on an idle chat", async () => {
    await loadChat("host", 1)
    const first = { id: 1, text: "first?", attachments: [], queuedAtMs: 40 }
    const second = { id: 2, text: "second?", attachments: [], queuedAtMs: 40 }
    receiveReport({ type: "side", place: "host", bot: 1, pending: [first, second] })
    expect(chat()?.status).toBe("idle")
    receiveReport({ type: "message", place: "host", bot: 1, message: { id: 9, role: "user", parts: [{ type: "text", text: "second?" }], sentAtMs: 40, side: true } })
    expect(chat()?.side).toEqual([first])
    expect(chat()?.messages.map((message) => message.id)).toEqual([9])
  })

  it("loads the stored owner message when it attaches to a reply another device started", async () => {
    await loadChat("host", 1)
    mocks.subscribeBot.mockResolvedValue(true)
    const asked = { role: "user" as const, parts: [{ type: "text" as const, text: "From the desktop" }], sentAtMs: 7 }
    mocks.botHistory.mockResolvedValue({ messages: [asked], replying: [], queue: [], side: [] })
    await attachChat("host", 1)
    expect(chat()).toMatchObject({ status: "streaming", messages: [asked] })
  })

  it("queues, steers, removes and promotes messages through the daemon and reports failures", async () => {
    const outgoing = { text: "next", images: [], videos: [], files: [] }
    mocks.queueBotMessage.mockResolvedValue(undefined)
    await queueChat("host", 1, outgoing, false)
    await queueChat("host", 1, outgoing, true)
    expect(mocks.queueBotMessage.mock.calls).toEqual([
      ["host", 1, outgoing, false],
      ["host", 1, outgoing, true],
    ])
    await unqueueChat("host", 1, 4)
    await steerQueuedChat("host", 1, 5)
    expect(mocks.unqueueBotMessage).toHaveBeenCalledWith("host", 1, 4)
    expect(mocks.steerQueuedBotMessage).toHaveBeenCalledWith("host", 1, 5)

    await loadChat("host", 1)
    mocks.queueBotMessage.mockRejectedValue("offline")
    await expect(queueChat("host", 1, outgoing, true)).rejects.toBe("offline")
    expect(chat()?.error).toBe("Could not steer: offline")
  })

  it("keeps a synced message that lands while an older history snapshot is still loading", async () => {
    let resolve: (history: HistoryDto) => void = () => {}
    mocks.botHistory.mockReturnValue(new Promise<HistoryDto>((done) => { resolve = done }))
    const loading = loadChat("host", 1)
    const synced = { role: "user" as const, parts: [{ type: "text" as const, text: "From the desktop" }], sentAtMs: 20 }
    receiveReport({ type: "message", place: "host", bot: 1, message: synced })
    resolve({ messages: [{ role: "assistant", parts: [{ type: "text", text: "Earlier" }], sentAtMs: 10 }], replying: null, queue: [], side: [] })
    await loading
    expect(chat()?.messages.map((message) => message.sentAtMs)).toEqual([10, 20])
  })

  it("keeps streaming when only the history reload after attaching fails", async () => {
    await loadChat("host", 1)
    let emit: OnChunk = () => {}
    mocks.subscribeBot.mockImplementation((_place: string, _bot: number, onChunk: OnChunk) => {
      emit = onChunk
      return Promise.resolve(true)
    })
    mocks.botHistory.mockRejectedValue("offline")
    await attachChat("host", 1)
    emit({ type: "text", delta: "still here" })
    expect(chat()).toMatchObject({ status: "streaming", live: [{ type: "text", text: "still here" }], error: "Could not load the conversation: offline" })
  })

  describe("editing a sent message", () => {
    const stored: HistoryDto = {
      messages: [
        { id: 1, role: "user", parts: [{ type: "text", text: "first" }], sentAtMs: 1 },
        { id: 2, role: "assistant", parts: [{ type: "text", text: "one" }], sentAtMs: 2 },
        { id: 3, role: "user", parts: [{ type: "file", mimeType: "text/plain", name: "n.txt", size: 1, attachmentId: "3-n.txt" }, { type: "text", text: "second" }], sentAtMs: 3 },
        { id: 4, role: "assistant", parts: [{ type: "text", text: "two" }], sentAtMs: 4 },
      ],
      replying: null,
      queue: [],
      side: [],
    }

    beforeEach(async () => {
      forgetChat("host", 1)
      mocks.botHistory.mockResolvedValue(stored)
      await loadChat("host", 1)
    })

    it("rewinds the local chat to before the message, keeps its attachments and streams the new reply", async () => {
      let emit: OnChunk = () => {}
      mocks.editBotMessage.mockImplementation((_place: string, _bot: number, _id: number, _text: string, onChunk: OnChunk) => {
        emit = onChunk
        return Promise.resolve()
      })
      await editChatMessage("host", 1, 3, "second, fixed")

      expect(mocks.editBotMessage).toHaveBeenCalledWith("host", 1, 3, "second, fixed", expect.any(Function))
      expect(chat()?.messages.map((message) => message.sentAtMs).slice(0, 2)).toEqual([1, 2])
      expect(chat()?.messages).toHaveLength(3)
      expect(chat()?.messages.at(-1)?.parts).toEqual([stored.messages[2]?.parts[0], { type: "text", text: "second, fixed" }])
      expect(chat()).toMatchObject({ status: "sending", live: [] })

      emit({ type: "text", delta: "fresh" })
      expect(chat()).toMatchObject({ status: "streaming", live: [{ type: "text", text: "fresh" }] })
      mocks.botHistory.mockResolvedValue({
        messages: [...stored.messages.slice(0, 2), { id: 3, role: "user", parts: [{ type: "text", text: "second, fixed" }], sentAtMs: 9 }, { id: 4, role: "assistant", parts: [{ type: "text", text: "fresh" }], sentAtMs: 10 }],
        replying: null,
        queue: [],
        side: [],
      })
      emit({ type: "finished" })
      await flush()
      expect(chat()).toMatchObject({ status: "idle", live: null, error: null })
      expect(chat()?.messages.map((message) => message.id)).toEqual([1, 2, 3, 4])
    })

    it("restores the previous conversation and shows the error when the edit is refused", async () => {
      mocks.editBotMessage.mockRejectedValue("messages before a compaction cannot be edited")
      await expect(editChatMessage("host", 1, 3, "x")).rejects.toBe("messages before a compaction cannot be edited")
      expect(chat()?.messages).toEqual(stored.messages)
      expect(chat()).toMatchObject({ status: "idle", live: null, error: "Could not edit: messages before a compaction cannot be edited" })
    })

    it("re-attaches to the reply that was running when the edit is refused", async () => {
      mocks.subscribeBot.mockResolvedValue(true)
      await attachChat("host", 1)
      expect(chat()?.status).toBe("streaming")
      mocks.editBotMessage.mockRejectedValue("refused")
      mocks.subscribeBot.mockClear()
      await expect(editChatMessage("host", 1, 3, "x")).rejects.toBe("refused")
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)
      expect(chat()?.messages).toEqual(stored.messages)
      expect(chat()?.status).toBe("streaming")
    })

    it("refuses a message that is not in the chat", async () => {
      await expect(editChatMessage("host", 1, 99, "x")).rejects.toThrow("no longer in the chat")
      expect(mocks.editBotMessage).not.toHaveBeenCalled()
    })

    it("keeps its own optimistic message when the daemon announces the rewind", () => {
      mocks.editBotMessage.mockImplementation(() => new Promise(() => {}))
      void editChatMessage("host", 1, 3, "again")
      receiveReport({ type: "rewound", place: "host", bot: 1, fromId: 3 })
      expect(chat()?.messages.map((message) => message.sentAtMs).slice(0, 2)).toEqual([1, 2])
      expect(chat()?.messages.at(-1)?.parts.at(-1)).toEqual({ type: "text", text: "again" })
      expect(chat()?.status).toBe("sending")
    })

    it("prunes another device's chat and reloads it when the rewind arrives", async () => {
      receiveReport({ type: "rewound", place: "host", bot: 1, fromId: 3 })
      expect(chat()?.messages.map((message) => message.id)).toEqual([1, 2])
      mocks.botHistory.mockResolvedValue({ messages: stored.messages.slice(0, 2), replying: null, queue: [], side: [] })
      await flush()
      expect(mocks.botHistory).toHaveBeenCalledTimes(2)
      expect(chat()).toMatchObject({ status: "idle", live: null })
    })

    it("drops a stale history fetch that was in flight when the rewind arrived", async () => {
      let resolve: (history: HistoryDto) => void = () => {}
      mocks.botHistory.mockReturnValueOnce(new Promise<HistoryDto>((done) => { resolve = done }))
      const settling = loadChat("host", 1)
      mocks.botHistory.mockResolvedValue({ messages: stored.messages.slice(0, 2), replying: null, queue: [], side: [] })
      receiveReport({ type: "rewound", place: "host", bot: 1, fromId: 3 })
      resolve(stored)
      await settling
      await flush()
      expect(chat()?.messages.map((message) => message.id)).toEqual([1, 2])
    })
  })

  describe("when a turn starts on its own, as Voice Mode does", () => {
    it("streams it into a chat on screen and leaves chats nobody watches alone", async () => {
      mocks.subscribeBot.mockResolvedValue(true)
      await loadChat("host", 1)
      receiveReport({ type: "turn", place: "host", bot: 1, replying: true })
      expect(mocks.subscribeBot).not.toHaveBeenCalled()

      receiveReport({ type: "turn", place: "host", bot: 1, replying: false })
      const unwatch = watchChat("host", 1)
      receiveReport({ type: "turn", place: "host", bot: 1, replying: true })
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)
      expect(chat()?.status).toBe("streaming")
      unwatch()
    })

    it("attaches the next queued turn that starts while the finished reply is still reloading", async () => {
      let emit: OnChunk = () => {}
      mocks.subscribeBot.mockImplementation((_place: string, _bot: number, onChunk: OnChunk) => {
        emit = onChunk
        return Promise.resolve(true)
      })
      const unwatch = watchChat("host", 1)
      await loadChat("host", 1)
      receiveReport({ type: "turn", place: "host", bot: 1, replying: true })
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)

      let release: (history: HistoryDto) => void = () => {}
      mocks.botHistory.mockReturnValueOnce(new Promise<HistoryDto>((resolve) => { release = resolve }))
      emit({ type: "finished" })
      await flush()
      receiveReport({ type: "turn", place: "host", bot: 1, replying: false })
      receiveReport({ type: "turn", place: "host", bot: 1, replying: true })
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(1)
      release(EMPTY)
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(2)
      expect(chat()?.status).toBe("streaming")

      mocks.botHistory.mockResolvedValue(EMPTY)
      emit({ type: "finished" })
      await flush()
      expect(mocks.subscribeBot).toHaveBeenCalledTimes(2)
      expect(chat()?.status).toBe("idle")
      unwatch()
    })
  })
})
