import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"

vi.mock("./ipc", () => ({
  botBeginUpload: vi.fn(() => Promise.resolve("up-1")),
  botDiscardUploads: vi.fn(() => Promise.resolve()),
  botUploadChunk: vi.fn(() => Promise.resolve()),
  botHistory: vi.fn(),
  queueBotMessage: vi.fn(),
  sendToBot: vi.fn(),
  steerQueuedBotMessage: vi.fn(),
  stopBot: vi.fn(),
  subscribeBot: vi.fn(),
  unqueueBotMessage: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

vi.mock("./model-menu", () => ({ BotModelMenu: () => <span data-model-menu="" /> }))

import { createAttachment } from "@/components/ai-elements/prompt-attachments"

import { DesktopComposer, QueuedMessages, useChatActions } from "./chat"
import { EMPTY_CHAT, forgetChat, type BotChatState } from "./chat-store"
import { getBotDraft, getBotDraftFiles, setBotDraft, setBotDraftFiles } from "./drafts"
import { botBeginUpload, botDiscardUploads, sendToBot, type Bot } from "./ipc"

const BOT: Bot = {
  id: 1,
  spec: {
    name: "Keeper",
    avatar: { shape: "star", color: "#fff" },
    provider: "demo",
    model: null,
    effort: null,
    soul: "",
    instructions: "",
    extra_args: "",
  },
}

const QUEUE = [
  { id: 3, text: "Then run the tests", attachments: [], queuedAtMs: 1 },
  { id: 4, text: "", attachments: ["shot.png", "log.txt"], queuedAtMs: 2 },
]

function composer(chat: BotChatState): string {
  return renderToStaticMarkup(<DesktopComposer bot={BOT} chat={chat} place="host" />)
}

describe("desktop composer queue and steer", () => {
  beforeEach(() => {
    setBotDraft("host", 1, "")
  })

  it("lists queued messages with steer and remove controls and nothing when the queue is empty", () => {
    const html = renderToStaticMarkup(<QueuedMessages replying queue={QUEUE} onRemove={() => {}} onSteer={() => {}} />)
    expect(html).toContain("2 messages queued")
    expect(html).toContain("sends when the reply finishes")
    expect(html).toContain("Then run the tests")
    expect(html).toContain("2 attachments")
    expect(html.match(/data-queued-steer/g)).toHaveLength(2)
    expect(html.match(/aria-label="Remove queued message"/g)).toHaveLength(2)
    expect(renderToStaticMarkup(<QueuedMessages queue={QUEUE} replying={false} onRemove={() => {}} onSteer={() => {}} />)).toContain("paused, Steer sends one now")
    expect(renderToStaticMarkup(<QueuedMessages queue={[]} replying={false} onRemove={() => {}} onSteer={() => {}} />)).toBe("")
  })

  it("sends with the arrow while the agent replies and a draft is typed, and stops when the draft is empty", () => {
    const streaming = { ...EMPTY_CHAT, status: "streaming" as const, live: [], queue: QUEUE }
    setBotDraft("host", 1, "Use staging instead")
    const typing = composer(streaming)
    expect(typing).toContain("data-composer-send")
    expect(typing).not.toContain("data-composer-stop")
    expect(typing).not.toContain("data-composer-queue")
    expect(typing).not.toContain("data-composer-steer")
    expect(typing.match(/data-queued-steer/g)).toHaveLength(QUEUE.length)

    setBotDraft("host", 1, "")
    const empty = composer(streaming)
    expect(empty).toContain("data-composer-stop")
    expect(empty).not.toContain("data-composer-send")

    const idle = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(idle).toContain("data-composer-send")
    expect(idle).not.toContain("data-composer-stop")
    expect(idle).not.toContain("data-chat-queue")
  })

  it("lays out two rows: the mention field spans the full width above a toolbar with attach on the left and model menu plus send on the right", () => {
    const html = composer({ ...EMPTY_CHAT, status: "idle" })
    const textarea = html.indexOf('role="textbox"')
    const toolbar = html.indexOf('data-slot="prompt-input-toolbar"')
    const attach = html.indexOf("data-prompt-attach")
    const model = html.indexOf("data-model-menu")
    const send = html.indexOf("data-composer-send")
    expect(textarea).toBeGreaterThan(-1)
    expect(textarea).toBeLessThan(toolbar)
    expect(toolbar).toBeLessThan(attach)
    expect(attach).toBeLessThan(model)
    expect(model).toBeLessThan(send)
    const textareaTag = html.slice(html.lastIndexOf("<div", textarea), html.indexOf(">", textarea))
    expect(textareaTag).toContain("w-full")
    expect(textareaTag).toContain('contentEditable="true"')
    expect(textareaTag).toContain('aria-placeholder="Ask Keeper"')
    const body = html.slice(html.lastIndexOf('<div class="', html.indexOf('data-slot="prompt-input-body"')), toolbar)
    expect(body).not.toContain("data-prompt-attach")
    expect(body).not.toContain("data-model-menu")
    expect(body).not.toContain("data-composer-send")
    expect(html.match(/data-slot="prompt-input-toolbar"/g)).toHaveLength(1)
  })

  it("renders the attachment tiles row before the mention field row", () => {
    const html = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(html.indexOf("data-chat-composer")).toBeLessThan(html.indexOf("data-agent-mention-input"))
  })
})

describe("desktop composer draft attachments", () => {
  let revoke: MockInstance<typeof URL.revokeObjectURL>

  beforeEach(() => {
    revoke = vi.spyOn(URL, "revokeObjectURL")
    forgetChat("host", 1)
    setBotDraft("host", 1, "")
    setBotDraftFiles("host", 1, [])
    vi.mocked(sendToBot).mockReset()
  })

  afterEach(() => {
    revoke.mockRestore()
  })

  const shot = () => createAttachment(new File(["png"], "shot.png", { type: "image/png" }))

  it("renders the attachments already in the draft as tiles", () => {
    const attachment = shot()
    setBotDraftFiles("host", 1, [attachment])
    const html = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(html).toContain('data-attachment-kind="image"')
    expect(html).toContain(attachment.url)
  })

  it("keeps the draft attachments and text when the message cannot be prepared", async () => {
    const file = new File(["%PDF"], "big.pdf", { type: "application/pdf" })
    Object.defineProperty(file, "size", { value: 101 * 1024 * 1024 })
    const big = createAttachment(file)
    await useChatActions("host", 1).submit({ text: "Review this", files: [big] })
    expect(sendToBot).not.toHaveBeenCalled()
    expect(getBotDraft("host", 1)).toBe("Review this")
    expect(getBotDraftFiles("host", 1)).toEqual([big])
    expect(revoke).not.toHaveBeenCalled()
  })

  it("keeps the draft attachments and text when sending fails", async () => {
    vi.mocked(sendToBot).mockRejectedValue(new Error("offline"))
    const attachment = shot()
    await useChatActions("host", 1).submit({ text: "Look", files: [attachment] })
    expect(botDiscardUploads).toHaveBeenCalledWith("host", 1, ["up-1"])
    expect(getBotDraft("host", 1)).toBe("Look")
    expect(getBotDraftFiles("host", 1)).toEqual([attachment])
    expect(revoke).not.toHaveBeenCalled()
  })

  it("does not overwrite what was typed while a failed send was in flight", async () => {
    vi.mocked(sendToBot).mockImplementation(() => {
      setBotDraft("host", 1, "Next thought")
      return Promise.reject(new Error("offline"))
    })
    const attachment = shot()
    await useChatActions("host", 1).submit({ text: "Look", files: [attachment] })
    expect(getBotDraft("host", 1)).toBe("Next thought")
    expect(getBotDraftFiles("host", 1)).toEqual([attachment])
  })

  it("keeps the draft and never sends when an attachment fails to upload", async () => {
    vi.mocked(sendToBot).mockClear()
    vi.mocked(botBeginUpload).mockRejectedValueOnce(new Error("the agent host is offline"))
    const attachment = shot()
    await useChatActions("host", 1).submit({ text: "Look", files: [attachment] })
    expect(sendToBot).not.toHaveBeenCalled()
    expect(getBotDraft("host", 1)).toBe("Look")
    expect(getBotDraftFiles("host", 1)).toEqual([attachment])
  })

  it("releases the preview urls once the message went out", async () => {
    vi.mocked(sendToBot).mockResolvedValue(undefined)
    const attachment = shot()
    await useChatActions("host", 1).submit({ text: "Look", files: [attachment] })
    expect(sendToBot).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendToBot).mock.calls[0]?.[2].images).toEqual([{ mimeType: "image/png", name: attachment.name, upload: "up-1", size: attachment.file.size }])
    expect(getBotDraftFiles("host", 1)).toEqual([])
    expect(revoke).toHaveBeenCalledWith(attachment.url)
  })
})
