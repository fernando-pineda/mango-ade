import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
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

import { DesktopComposer, QueuedMessages } from "./chat"
import { EMPTY_CHAT, type BotChatState } from "./chat-store"
import { setBotDraft } from "./drafts"
import type { Bot } from "./ipc"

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
