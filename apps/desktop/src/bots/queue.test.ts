import type { FileUIPart } from "ai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const QUEUE_STORAGE_KEY = "mango.bot-queues.v1"

const mockBotHistory = vi.fn()
const mockDeleteBot = vi.fn<() => Promise<void>>()
const mockListBots = vi.fn()
const mockSendToBot = vi.fn()

vi.mock("./ipc", () => ({
  botHistory: mockBotHistory,
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: mockDeleteBot,
  listBots: mockListBots,
  onBotReport: vi.fn(),
  sendToBot: mockSendToBot,
  setBotProviderEnabled: vi.fn(),
}))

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

async function loadQueueModule() {
  vi.resetModules()
  return await import("./queue")
}

describe("bot persistent FIFO queue", () => {
  let memoryStorage: Storage

  beforeEach(() => {
    memoryStorage = createMemoryStorage()
    vi.stubGlobal("localStorage", memoryStorage)
    mockBotHistory.mockReset().mockResolvedValue({ messages: [], replying: null })
    mockDeleteBot.mockReset().mockResolvedValue(undefined)
    mockListBots.mockReset().mockResolvedValue([])
    mockSendToBot.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("enqueues and dequeues strictly in FIFO order and persists across reloads", async () => {
    const queue = await loadQueueModule()
    const image: FileUIPart = {
      type: "file",
      mediaType: "image/png",
      filename: "shot.png",
      url: "data:image/png;base64,AQID",
    }

    const r1 = queue.enqueueBotMessage("local", 1, { text: "First task", files: [] })
    const r2 = queue.enqueueBotMessage("local", 1, { text: "Second task", files: [image] })
    const r3 = queue.enqueueBotMessage("local", 1, { text: "Third task", files: [] })
    expect(r1.ok && r2.ok && r3.ok).toBe(true)

    queue.enqueueBotMessage("local", 2, { text: "Other bot task", files: [] })
    queue.pauseBotQueue("local", 1)

    const reloaded = await loadQueueModule()
    const state = reloaded.getBotQueue("local", 1)
    expect(state.paused).toBe(true)
    expect(state.items.map((item) => item.text)).toEqual(["First task", "Second task", "Third task"])
    expect(state.items[1]?.files).toEqual([image])
    expect(reloaded.getBotQueue("local", 2).items.map((item) => item.text)).toEqual(["Other bot task"])

    reloaded.resumeBotQueue("local", 1)
    expect(reloaded.getBotQueue("local", 1).paused).toBe(false)
    expect(reloaded.peekBotQueue("local", 1)?.text).toBe("First task")
    expect(reloaded.dequeueBotMessage("local", 1)?.text).toBe("First task")
    const second = reloaded.dequeueBotMessage("local", 1)
    expect(second?.text).toBe("Second task")
    expect(second ? reloaded.toBotImageInputs(second.files) : []).toEqual([
      { mimeType: "image/png", name: "shot.png", dataBase64: "AQID" },
    ])
    expect(second ? reloaded.toBotVideoInputs(second.files) : []).toEqual([])

    const video: FileUIPart = {
      type: "file",
      mediaType: "video/mp4",
      filename: "clip.mp4",
      url: "data:video/mp4;base64,BAUG",
    }
    const pdf: FileUIPart = {
      type: "file",
      mediaType: "application/pdf",
      filename: "doc.pdf",
      url: "data:application/pdf;base64,JVBERg==",
    }
    const queuedVideo = reloaded.enqueueBotMessage("local", 1, { text: "Check clip", files: [image, video, pdf] })
    expect(queuedVideo.ok).toBe(true)
    const dequeuedMixed = reloaded.dequeueBotMessage("local", 1)
    expect(dequeuedMixed?.text).toBe("Third task")
    const dequeuedVideo = reloaded.dequeueBotMessage("local", 1)
    expect(dequeuedVideo ? reloaded.toBotImageInputs(dequeuedVideo.files) : []).toEqual([
      { mimeType: "image/png", name: "shot.png", dataBase64: "AQID" },
    ])
    expect(dequeuedVideo ? reloaded.toBotVideoInputs(dequeuedVideo.files) : []).toEqual([
      { mimeType: "video/mp4", name: "clip.mp4", dataBase64: "BAUG" },
    ])
    expect(dequeuedVideo ? reloaded.toBotFileInputs(dequeuedVideo.files) : []).toEqual([
      { mimeType: "application/pdf", name: "doc.pdf", dataBase64: "JVBERg==" },
    ])
    expect(reloaded.dequeueBotMessage("local", 1)).toBeNull()
  })

  it("supports canceling individual items and clearing all items", async () => {
    const queue = await loadQueueModule()
    const first = queue.enqueueBotMessage("host", 7, { text: "One", files: [] })
    const second = queue.enqueueBotMessage("host", 7, { text: "Two", files: [] })
    const third = queue.enqueueBotMessage("host", 7, { text: "Three", files: [] })
    if (!first.ok || !second.ok || !third.ok) throw new Error("enqueue failed")

    queue.removeBotQueueItem("host", 7, second.item.id)
    expect(queue.getBotQueue("host", 7).items.map((item) => item.text)).toEqual(["One", "Three"])

    queue.clearBotQueue("host", 7)
    expect(queue.getBotQueue("host", 7)).toEqual({ paused: false, items: [] })
    expect(memoryStorage.getItem(QUEUE_STORAGE_KEY)).toBeNull()
  })

  it("handles corrupt storage gracefully and rejects oversized image attachments on quota overflow", async () => {
    memoryStorage.setItem(QUEUE_STORAGE_KEY, "{broken-json")
    const afterCorrupt = await loadQueueModule()
    expect(afterCorrupt.getBotQueue("local", 1)).toEqual({ paused: false, items: [] })

    memoryStorage.setItem(
      QUEUE_STORAGE_KEY,
      JSON.stringify({
        "local:1": {
          paused: true,
          items: [
            { id: "ok-1", text: "Valid", files: [], queuedAtMs: 100 },
            { id: 999, text: "Invalid" },
          ],
        },
        "local:2": { paused: "nope", items: [] },
      }),
    )
    const afterPartial = await loadQueueModule()
    expect(afterPartial.getBotQueue("local", 1).items).toHaveLength(0)

    const existing = afterPartial.enqueueBotMessage("local", 1, { text: "Kept", files: [] })
    expect(existing.ok).toBe(true)

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => memoryStorage.getItem(key),
      removeItem: (key: string) => {
        memoryStorage.removeItem(key)
      },
      setItem: () => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError")
      },
    })

    const overflow = afterPartial.enqueueBotMessage("local", 1, {
      text: "",
      files: [{ type: "file", mediaType: "image/png", filename: "huge.png", url: "data:image/png;base64,AAAA" }],
    })
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.error).toContain("quota")
    expect(afterPartial.getBotQueue("local", 1).items.map((item) => item.text)).toEqual(["Kept"])
  })

  it("dispatches queued messages in FIFO order in background when unmounted bot becomes idle and clears on removeBot", async () => {
    vi.resetModules()
    const queue = await import("./queue")
    const store = await import("./store")

    queue.enqueueBotMessage("local", 3, { text: "Queued 1", files: [] })
    queue.enqueueBotMessage("local", 3, { text: "Queued 2", files: [] })
    queue.enqueueBotMessage("local", 4, { text: "Paused item", files: [] })
    queue.pauseBotQueue("local", 4)

    mockListBots.mockResolvedValue([
      {
        bot: {
          id: 3,
          spec: { name: "Runner", avatar: { shape: "circle", color: "#38bdf8" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", turn_reminder: "" },
        },
        replying: false,
      },
      {
        bot: {
          id: 4,
          spec: { name: "Paused", avatar: { shape: "circle", color: "#38bdf8" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", turn_reminder: "" },
        },
        replying: false,
      },
    ])
    mockSendToBot.mockImplementation(
      async (_place: string, _bot: number, _text: string, _images: unknown[], onChunk: (chunk: { type: string }) => void) => {
        await Promise.resolve()
        onChunk({ type: "finished" })
      },
    )

    await store.refreshBots("local")
    for (let i = 0; i < 8; i += 1) await Promise.resolve()

    expect(mockSendToBot).toHaveBeenCalledTimes(2)
    expect(mockSendToBot.mock.calls[0]?.[2]).toBe("Queued 1")
    expect(mockSendToBot.mock.calls[1]?.[2]).toBe("Queued 2")
    expect(queue.getBotQueue("local", 3).items).toHaveLength(0)
    expect(queue.getBotQueue("local", 4).items.map((item) => item.text)).toEqual(["Paused item"])

    await store.removeBot("local", 4)
    expect(queue.getBotQueue("local", 4)).toEqual({ paused: false, items: [] })
  })
})
