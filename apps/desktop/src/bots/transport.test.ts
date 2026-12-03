import type { UIMessageChunk } from "ai"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { BotUIMessage } from "./chunks"
import type { BotChunk } from "./ipc"

const ipcMock = vi.hoisted(() => ({
  sendToBot: vi.fn<(place: string, bot: number, text: string, images: unknown, onChunk: (chunk: BotChunk) => void) => Promise<void>>(),
  readBotAttachment: vi.fn<(place: string, bot: number, id: string) => Promise<ArrayBuffer>>(),
  subscribeToBot: vi.fn<(place: string, bot: number, onChunk: (chunk: BotChunk) => void) => Promise<boolean>>(),
  stopBot: vi.fn<(place: string, bot: number) => Promise<void>>(),
  botHistory: vi.fn(),
}))

vi.mock("./ipc", () => ({
  sendToBot: ipcMock.sendToBot,
  readBotAttachment: ipcMock.readBotAttachment,
  subscribeToBot: ipcMock.subscribeToBot,
  stopBot: ipcMock.stopBot,
  botHistory: ipcMock.botHistory,
}))

import { stopBotTurn } from "./background-sync"
import { botTransport } from "./transport"

async function drain(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
  const reader = stream.getReader()
  const chunks: UIMessageChunk[] = []
  for (;;) {
    const next = await reader.read()
    if (next.done) return chunks
    chunks.push(next.value)
  }
}

describe("botTransport", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ipcMock.stopBot.mockResolvedValue(undefined)
  })

  it("detaches locally on abort without calling stopBot on the daemon", async () => {
    const captured: { deliver: ((chunk: BotChunk) => void) | null } = { deliver: null }
    ipcMock.sendToBot.mockImplementation((_place, _bot, _text, _images, onChunk) => {
      captured.deliver = onChunk
      return new Promise(() => {})
    })

    const transport = botTransport("local", 7)
    const controller = new AbortController()
    const messages: BotUIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "work in background" }] }]
    const stream = await transport.sendMessages({
      chatId: "local-7",
      messages,
      abortSignal: controller.signal,
      trigger: "submit-message",
      messageId: undefined,
    })

    const readAll = drain(stream)
    captured.deliver?.({ type: "text", delta: "starting" })
    controller.abort()
    captured.deliver?.({ type: "text", delta: "ignored after detach" })

    const chunks = await readAll
    expect(chunks.some((chunk) => chunk.type === "text-delta" && chunk.delta === "starting")).toBe(true)
    expect(chunks.some((chunk) => chunk.type === "text-delta" && chunk.delta === "ignored after detach")).toBe(false)
    expect(ipcMock.stopBot).not.toHaveBeenCalled()
  })

  it("returns null from reconnectToStream when the daemon bot is idle", async () => {
    ipcMock.subscribeToBot.mockResolvedValue(false)
    const transport = botTransport("local", 7)
    const stream = await transport.reconnectToStream({ chatId: "local-7" })
    expect(stream).toBeNull()
    expect(transport.resumeStreamIsReplay).toBe(true)
  })

  it("replays buffered and live chunks on reconnectToStream and never stops the daemon on abort", async () => {
    const captured: { deliver: ((chunk: BotChunk) => void) | null } = { deliver: null }
    ipcMock.subscribeToBot.mockImplementation((_place, _bot, onChunk) => {
      onChunk({ type: "text", delta: "replayed " })
      captured.deliver = onChunk
      return Promise.resolve(true)
    })

    const transport = botTransport("local", 7)
    const stream = await transport.reconnectToStream({ chatId: "local-7" })
    expect(stream).not.toBeNull()
    if (stream === null) return

    const readAll = drain(stream)
    captured.deliver?.({ type: "text", delta: "live" })
    captured.deliver?.({ type: "finished" })

    const chunks = await readAll
    const deltas = chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.delta)
    expect(deltas).toEqual(["replayed ", "live"])
    expect(chunks.at(-1)?.type).toBe("finish")
    expect(ipcMock.stopBot).not.toHaveBeenCalled()
  })

  it("sends structured image attachments and image-only messages without stringifying files", async () => {
    ipcMock.sendToBot.mockImplementation((_place, _bot, _text, _images, onChunk) => {
      onChunk({ type: "text", delta: "saw image" })
      onChunk({ type: "finished" })
      return Promise.resolve()
    })

    const transport = botTransport("local", 7)
    const messages: BotUIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/png", filename: "shot.png", url: "data:image/png;base64,AQID" },
        ],
      },
    ]
    const stream = await transport.sendMessages({
      chatId: "local-7",
      messages,
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
    })
    await drain(stream)

    expect(ipcMock.sendToBot).toHaveBeenCalledWith(
      "local",
      7,
      "",
      [{ mimeType: "image/png", name: "shot.png", dataBase64: "AQID" }],
      expect.any(Function),
    )
  })

  it("sends structured video attachments and mixed media messages without stringifying files", async () => {
    ipcMock.sendToBot.mockImplementation((_place, _bot, _text, _images, onChunk) => {
      onChunk({ type: "text", delta: "saw video" })
      onChunk({ type: "finished" })
      return Promise.resolve()
    })

    const transport = botTransport("local", 7)
    const messages: BotUIMessage[] = [
      {
        id: "u2",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/png", filename: "shot.png", url: "data:image/png;base64,AQID" },
          { type: "file", mediaType: "video/mp4", filename: "clip.mp4", url: "data:video/mp4;base64,BAUG" },
          { type: "text", text: "Review both" },
        ],
      },
    ]
    const stream = await transport.sendMessages({
      chatId: "local-7",
      messages,
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
    })
    await drain(stream)

    expect(ipcMock.sendToBot).toHaveBeenCalledWith(
      "local",
      7,
      "Review both",
      [{ mimeType: "image/png", name: "shot.png", dataBase64: "AQID" }],
      expect.any(Function),
      [{ mimeType: "video/mp4", name: "clip.mp4", dataBase64: "BAUG" }],
      [],
    )
  })

  it("routes non-media files (pdf, md, unsupported media) to the files argument", async () => {
    ipcMock.sendToBot.mockImplementation((_place, _bot, _text, _images, onChunk) => {
      onChunk({ type: "text", delta: "saw files" })
      onChunk({ type: "finished" })
      return Promise.resolve()
    })

    const transport = botTransport("local", 7)
    const messages: BotUIMessage[] = [
      {
        id: "u3",
        role: "user",
        parts: [
          { type: "file", mediaType: "application/pdf", filename: "doc.pdf", url: "data:application/pdf;base64,JVBERg==" },
          { type: "file", mediaType: "text/markdown", filename: "notes.md", url: "data:text/markdown;base64,IyBOb3Rlcw==" },
          { type: "file", mediaType: "image/heic", filename: "photo.heic", url: "data:image/heic;base64,AAAA" },
          { type: "text", text: "Read these" },
        ],
      },
    ]
    const stream = await transport.sendMessages({
      chatId: "local-7",
      messages,
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
    })
    await drain(stream)

    expect(ipcMock.sendToBot).toHaveBeenCalledWith(
      "local",
      7,
      "Read these",
      [],
      expect.any(Function),
      [],
      [
        { mimeType: "application/pdf", name: "doc.pdf", dataBase64: "JVBERg==" },
        { mimeType: "text/markdown", name: "notes.md", dataBase64: "IyBOb3Rlcw==" },
        { mimeType: "image/heic", name: "photo.heic", dataBase64: "AAAA" },
      ],
    )
  })

  it("refetches attachment bytes for history-loaded file parts on resend", async () => {
    ipcMock.sendToBot.mockImplementation((_place, _bot, _text, _images, onChunk) => {
      onChunk({ type: "finished" })
      return Promise.resolve()
    })
    ipcMock.readBotAttachment.mockResolvedValue(new Uint8Array([37, 80, 68, 70]).buffer)

    const transport = botTransport("local", 7)
    const messages: BotUIMessage[] = [
      {
        id: "u4",
        role: "user",
        parts: [
          {
            type: "file",
            mediaType: "application/pdf",
            filename: "report.pdf",
            url: "mango-bot-attachment://local/7/1700-0-report.pdf?size=617",
          },
          { type: "text", text: "retry this" },
        ],
      },
    ]
    const stream = await transport.sendMessages({
      chatId: "local-7",
      messages,
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
    })
    await drain(stream)

    expect(ipcMock.readBotAttachment).toHaveBeenCalledWith("local", 7, "1700-0-report.pdf")
    expect(ipcMock.sendToBot).toHaveBeenCalledWith(
      "local",
      7,
      "retry this",
      [],
      expect.any(Function),
      [],
      [{ mimeType: "application/pdf", name: "report.pdf", dataBase64: "JVBERg==" }],
    )
  })

  it("calls stopBot explicitly only through stopBotTurn and clears watching state", async () => {
    const stopLocal = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const onFailure = vi.fn<(message: string | null) => void>()
    const onSettled = vi.fn<() => void>()

    stopBotTurn("local", 7, true, stopLocal, onFailure, { onSettled })
    await Promise.resolve()
    await Promise.resolve()

    expect(onFailure).toHaveBeenCalledWith(null)
    expect(stopLocal).toHaveBeenCalledTimes(1)
    expect(ipcMock.stopBot).toHaveBeenCalledWith("local", 7)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it("discards incoming chunks when reconnectToStream aborts before resolving or after cancel", async () => {
    const captured: {
      deliver: ((chunk: BotChunk) => void) | null
      resolveSub: ((active: boolean) => void) | null
    } = { deliver: null, resolveSub: null }
    ipcMock.subscribeToBot.mockImplementation((_place, _bot, onChunk) => {
      captured.deliver = onChunk
      return new Promise<boolean>((resolve) => {
        captured.resolveSub = resolve
      })
    })

    const transport = botTransport("host", 9)
    const controller = new AbortController()
    const pending = transport.reconnectToStream({ chatId: "host-9", abortSignal: controller.signal })

    captured.deliver?.({ type: "text", delta: "before-abort" })
    controller.abort()
    captured.resolveSub?.(true)

    const stream = await pending
    expect(stream).toBeNull()

    captured.deliver?.({ type: "text", delta: "after-abort" })
    captured.deliver?.({ type: "finished" })

    const secondDeliver: { fn: ((chunk: BotChunk) => void) | null } = { fn: null }
    ipcMock.subscribeToBot.mockImplementationOnce((_place, _bot, onChunk) => {
      secondDeliver.fn = onChunk
      onChunk({ type: "text", delta: "live" })
      return Promise.resolve(true)
    })
    const activeStream = await transport.reconnectToStream({ chatId: "host-9" })
    if (activeStream === null) throw new Error("expected an active stream")
    const reader = activeStream.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    await reader.cancel()
    expect(() => {
      secondDeliver.fn?.({ type: "text", delta: "ignored-after-cancel" })
    }).not.toThrow()
  })
})
