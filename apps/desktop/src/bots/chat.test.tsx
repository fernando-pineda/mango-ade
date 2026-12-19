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

import { ChatTranscript, DesktopComposer, QueuedMessages, useChatActions } from "./chat"
import { EMPTY_CHAT, forgetChat, type BotChatState } from "./chat-store"
import { getBotDraft, getBotDraftFiles, setBotDraft, setBotDraftFiles } from "./drafts"
import { botBeginUpload, botDiscardUploads, sendToBot, type Bot } from "./ipc"
import { getReplyTarget, setReplyTarget } from "./reply"
import { voiceCallStore, voiceStatusStore, type VoiceCall } from "./voice-store"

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

function buttonTag(html: string, marker: string): string {
  const at = html.indexOf(marker)
  expect(at).toBeGreaterThan(-1)
  return html.slice(html.lastIndexOf("<button", at), html.indexOf(">", at) + 1)
}

describe("desktop composer queue and steer", () => {
  beforeEach(() => {
    setBotDraft("host", 1, "")
    voiceStatusStore.set(new Map())
  })

  it("puts the Voice Mode button directly left of Send, disabled until a Gemini key is set", () => {
    const voiceStatus = {
      supported: true,
      configured: false,
      keyEntry: "gemini-api-key",
      voice: "Fola",
      model: "gemini-live-1",
      voices: ["Fola"],
      models: ["gemini-live-1"],
    }
    for (const configured of [false, true]) {
      voiceStatusStore.set(new Map([["host", { ...voiceStatus, configured }]]))
      const html = composer(EMPTY_CHAT)
      const voice = html.indexOf("data-voice-mode=")
      const send = html.indexOf('aria-label="Send message"')
      expect(voice).toBeGreaterThan(-1)
      expect(send).toBeGreaterThan(voice)
      expect(html.slice(voice, send).match(/<button/g)).toHaveLength(1)
      const tag = buttonTag(html, "data-voice-mode=")
      expect(tag).toContain(configured ? 'data-voice-mode="ready"' : 'data-voice-mode="unavailable"')
      expect(tag.includes('aria-disabled="true"')).toBe(!configured)
    }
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

describe("side replies in the transcript", () => {
  it("shows pending side questions with an answering state, side replies with a label, and keeps the live reply last", () => {
    const chat: BotChatState = {
      ...EMPTY_CHAT,
      status: "streaming",
      messages: [
        { id: 1, role: "user", parts: [{ type: "text", text: "Build the landing page" }], sentAtMs: 1 },
        { id: 2, role: "user", parts: [{ type: "text", text: "How is it going?" }], sentAtMs: 2, side: true },
        { id: 3, role: "assistant", parts: [{ type: "text", text: "Hero is half done." }], sentAtMs: 3, side: true },
      ],
      side: [{ id: 9, text: "Also make the button green", attachments: ["logo.png"], queuedAtMs: 4 }],
      live: [{ type: "text", text: "Styling the hero now" }],
    }
    const html = renderToStaticMarkup(<ChatTranscript bot={BOT} chat={chat} place="host" />)
    const label = html.indexOf("Replied while working")
    const pending = html.indexOf("Also make the button green")
    const answering = html.indexOf("Keeper is answering")
    const live = html.indexOf("Styling the hero now")
    expect(html).toContain("data-side-reply")
    expect(html).toContain("logo.png")
    expect(label).toBeGreaterThan(-1)
    expect(label).toBeLessThan(pending)
    expect(pending).toBeLessThan(answering)
    expect(answering).toBeLessThan(live)
    expect(html.match(/aria-label="Edit message"/g)).toHaveLength(2)
    expect(html.match(/<button[^>]*disabled=""[^>]*aria-label="Edit message"|<button[^>]*aria-label="Edit message"[^>]*disabled=""/g)).toHaveLength(1)
  })

  it("renders a 1:1 conversation without bubbles, bubble times or date dividers and keeps reply, quote, copy and edit", () => {
    const now = Date.now()
    const day = 86_400_000
    const html = renderToStaticMarkup(
      <ChatTranscript
        bot={BOT}
        chat={{
          ...EMPTY_CHAT,
          status: "idle",
          messages: [
            { id: 1, role: "user", parts: [{ type: "text", text: "Plan the launch" }], sentAtMs: now - 3 * day },
            { id: 2, role: "assistant", parts: [{ type: "reasoning", text: "weighing" }, { type: "text", text: "Here is the plan" }], sentAtMs: now - 3 * day + 1 },
            { id: 3, role: "user", parts: [{ type: "reply", messageId: 2, author: "Keeper", bot: 1, excerpt: "Here is the plan" }, { type: "text", text: "Ship it" }], sentAtMs: now },
          ],
        }}
        place="host"
      />,
    )
    expect(html).toContain("Here is the plan")
    expect(html).not.toContain("data-bubble")
    expect(html).not.toContain("data-bubble-time")
    expect(html).not.toContain("data-date-divider")
    expect(html).toContain('data-quoted-reply="2"')
    expect(html.match(/aria-label="Reply"/g)).toHaveLength(3)
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2)
    expect(html.match(/aria-label="Edit message"/g)).toHaveLength(2)
    expect(html).toContain("rounded-2xl bg-background-primary-default px-3 py-[11px]")
  })

  it("renders no answering state without pending side questions", () => {
    const html = renderToStaticMarkup(<ChatTranscript bot={BOT} chat={{ ...EMPTY_CHAT, status: "streaming", live: [] }} place="host" />)
    expect(html).not.toContain("data-side-replying")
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

  it("sends the picked reply with the message, clears it, and puts it back when sending fails", async () => {
    const reply = { messageId: 7, author: "Keeper", bot: 1, excerpt: "the plan" }
    vi.mocked(sendToBot).mockResolvedValueOnce(undefined)
    setReplyTarget("host:1", reply)
    await useChatActions("host", 1).submit({ text: "why?", files: [] })
    expect(vi.mocked(sendToBot).mock.calls.at(-1)?.[2].reply).toEqual(reply)
    expect(getReplyTarget("host:1")).toBeUndefined()

    forgetChat("host", 1)
    vi.mocked(sendToBot).mockRejectedValueOnce(new Error("offline"))
    setReplyTarget("host:1", reply)
    await useChatActions("host", 1).submit({ text: "again", files: [] })
    expect(getReplyTarget("host:1")).toEqual(reply)
    setReplyTarget("host:1", undefined)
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

const CALL: VoiceCall = {
  place: "host",
  bot: 1,
  phase: "live",
  micMuted: false,
  agentMuted: false,
  speaking: true,
  micLevel: 0,
  agentLevel: 0.4,
  heard: "and the docs",
  said: "On it, checking the logs.",
  saidAfter: 4,
  fresh: false,
  sent: false,
  ownerLast: false,
  tool: null,
  error: null,
}

describe("Voice Mode in the desktop chat", () => {
  afterEach(() => {
    voiceCallStore.set(null)
  })

  it("streams what Gemini says into a brand-new chat, after the sent request and before the agent's own live reply", () => {
    voiceCallStore.set(CALL)
    const fresh = renderToStaticMarkup(<ChatTranscript bot={BOT} chat={{ ...EMPTY_CHAT, status: "idle" }} place="host" />)
    expect(fresh).not.toContain('data-chat="empty"')
    expect(fresh).toContain("data-voice-reply")
    expect(fresh).toContain("On it, checking the logs.")

    const sent = { id: 5, role: "user" as const, parts: [{ type: "text" as const, text: "check the logs" }], sentAtMs: 1 }
    const working = renderToStaticMarkup(
      <ChatTranscript bot={BOT} chat={{ ...EMPTY_CHAT, status: "streaming", messages: [sent], live: [{ type: "text", text: "Reading the logs now" }] }} place="host" />,
    )
    expect(working.indexOf("check the logs")).toBeGreaterThan(-1)
    expect(working.indexOf("check the logs")).toBeLessThan(working.indexOf("data-voice-reply"))
    expect(working.indexOf("data-voice-reply")).toBeLessThan(working.indexOf("Reading the logs now"))
    expect(working.match(/On it, checking the logs\./g)).toHaveLength(1)

    const answered = { id: 6, role: "assistant" as const, parts: [{ type: "text" as const, text: "Logs are clean." }], sentAtMs: 2 }
    const done = renderToStaticMarkup(<ChatTranscript bot={BOT} chat={{ ...EMPTY_CHAT, status: "idle", messages: [sent, answered] }} place="host" />)
    expect(done).toContain("Logs are clean.")
    expect(done).not.toContain("data-voice-reply")

    voiceCallStore.set(null)
    expect(renderToStaticMarkup(<ChatTranscript bot={BOT} chat={{ ...EMPTY_CHAT, status: "idle" }} place="host" />)).toContain('data-chat="empty"')
  })

  it("wraps the composer in the halo and moves mute, speaker and end inside it while Voice Mode runs", () => {
    const idle = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(idle).toContain('data-voice-halo="idle"')
    expect(idle).toContain("bui-composer-loader-rect")
    expect(idle).toContain("bg-transparent")
    expect(idle).toContain("data-voice-mode=")
    expect(idle).not.toContain("data-voice-mic")

    voiceCallStore.set(CALL)
    const live = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(live).toContain('data-voice-halo="active"')
    expect(live).not.toContain("data-voice-bar=")
    expect(live).not.toContain("data-voice-mode=")
    expect(live).not.toContain("data-composer-send")
    expect(live).not.toContain('role="textbox"')
    expect(live).not.toContain("data-prompt-attach")
    expect(live).toContain("and the docs")
    const form = live.indexOf('data-slot="prompt-input"')
    const status = live.indexOf('data-voice-status="live"')
    const mic = live.indexOf("data-voice-mic")
    const speaker = live.indexOf("data-voice-speaker")
    const end = live.indexOf("data-voice-end")
    expect(form).toBeGreaterThan(-1)
    expect(form).toBeLessThan(status)
    expect(status).toBeLessThan(mic)
    expect(mic).toBeLessThan(speaker)
    expect(speaker).toBeLessThan(end)
    expect(live.indexOf("</form>")).toBeGreaterThan(end)

    const busy = composer({ ...EMPTY_CHAT, status: "streaming", live: [] })
    expect(busy).not.toContain("data-composer-stop")
    expect(busy.match(/data-voice-end/g)).toHaveLength(1)
  })
})
