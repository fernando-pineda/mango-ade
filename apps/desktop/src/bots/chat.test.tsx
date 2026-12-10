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

vi.mock("./model-menu", () => ({ BotModelMenu: () => null }))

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

  it("offers queue and steer next to stop while the agent replies and only send when idle", () => {
    setBotDraft("host", 1, "Use staging instead")
    const busy = composer({ ...EMPTY_CHAT, status: "streaming", live: [], queue: QUEUE })
    expect(busy).toContain("data-composer-queue")
    expect(busy).toContain("data-composer-steer")
    expect(busy).toContain("data-composer-stop")
    expect(busy).toContain('data-queued-message="3"')

    const idle = composer({ ...EMPTY_CHAT, status: "idle" })
    expect(idle).not.toContain("data-composer-queue")
    expect(idle).not.toContain("data-composer-steer")
    expect(idle).toContain("data-composer-send")
    expect(idle).not.toContain("data-chat-queue")
  })
})
