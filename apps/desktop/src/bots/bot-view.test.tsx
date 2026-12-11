import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  botHistory: vi.fn(),
  clearBot: vi.fn(),
  sendToBot: vi.fn(),
  stopBot: vi.fn(),
  subscribeBot: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

vi.mock("./screen-dialog", () => ({
  ScreenDialog: ({ open }: { open: boolean }): ReactNode => <output data-screen-dialog={String(open)} />,
}))

vi.mock("./tasks-dialog", () => ({ TasksDialog: () => null }))

import { placesStore } from "@/state/places"

import { BotView } from "./bot-view"
import { chatsStore, EMPTY_CHAT, type BotChatState } from "./chat-store"
import type { ListedBot, MessageDto } from "./ipc"
import { botsStore, shownBotStore } from "./store"

function listed(replying = false): ListedBot {
  return {
    bot: {
      id: 3,
      spec: {
        name: "Mango",
        avatar: { shape: "circle", color: "#ff6a1a" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        extra_args: "",
      },
    },
    replying,
  }
}

function showAgent(chat: Partial<BotChatState>, replying = false) {
  botsStore.set(new Map([["local", { bots: [listed(replying)], providers: [], error: null, providersError: null }]]))
  shownBotStore.set({ place: "local", bot: 3 })
  chatsStore.set(new Map([["local:3", { ...EMPTY_CHAT, status: "idle", ...chat }]]))
}

const PEER: MessageDto = {
  role: "system",
  parts: [{ type: "text", text: "Release branch is ready for your review\nand the changelog is attached." }],
  sentAtMs: 30,
  kind: "bot-message",
  peer: { place: "host", botId: 7, name: "Scout", avatar: { shape: "star", color: "#22c55e" } },
}

const COMPACTION: MessageDto = {
  role: "system",
  parts: [{ type: "text", text: "Compacted 12 messages after inactivity. We shipped v2 and agreed on the release checklist." }],
  sentAtMs: 40,
  kind: "compaction",
}

const REPORT: MessageDto = {
  role: "system",
  parts: [{ type: "text", text: "Tests are green on the branch" }],
  sentAtMs: 50,
  kind: "agent-report",
  agent: { session: 12, name: "builder", program: "demo" },
}

describe("BotView", () => {
  beforeEach(() => {
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    chatsStore.set(new Map())
  })

  it("renders the ACP chat with its composer and anchors the floating browser window over it", () => {
    showAgent({})

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-chat-composer=""')
    expect(html).toContain('aria-label="Ask Mango"')
    expect(html).toContain('aria-label="Open agent browser"')
    expect(html).toContain('data-screen-dialog="false"')
    expect(html).not.toContain("data-terminal-pane")
    expect(html).not.toContain("data-bot-terminal")
  })

  it("renders owner and agent turns with consecutive thoughts and tool calls stacked into one row, text and generative UI in order", () => {
    showAgent({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Check the release" }], sentAtMs: 1 },
        {
          role: "assistant",
          parts: [
            { type: "reasoning", text: "Look at the workers first" },
            { type: "tool", call: 1, action: { name: "agents" }, outcome: { type: "text", text: "builder" } },
            { type: "tool", call: 2, action: { name: "read_agent", agent: 12, lines: 40 }, outcome: { type: "text", text: "ok" } },
            { type: "text", text: "Everything is green." },
            { type: "ui", component: { kind: "callout", tone: "success", title: "Release ready", body: "All checks passed" } },
          ],
          sentAtMs: 2,
        },
      ],
    })

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-message="user"')
    expect(html).toContain("Check the release")
    expect(html.match(/data-tool-stack=/g)).toHaveLength(1)
    expect(html).toContain("Thought · 2 tools")
    expect(html).not.toContain("data-tool=")
    expect(html).not.toContain('data-part="reasoning"')
    expect(html).not.toContain("×2")
    expect(html.indexOf("Thought · 2 tools")).toBeLessThan(html.indexOf("Everything is green."))
    expect(html.indexOf("Everything is green.")).toBeLessThan(html.indexOf('data-ui="callout"'))
  })

  it("centers an inter-agent message with the sender's animated avatar above Message from its name", () => {
    showAgent({ messages: [PEER] })

    const html = renderToStaticMarkup(<BotView />)
    const notice = html.slice(html.indexOf('data-chat-notice="bot-message"'))

    expect(notice).toContain("<canvas")
    expect(notice.indexOf("<canvas")).toBeLessThan(notice.indexOf("Message from Scout"))
    expect(notice).toContain('data-notice-preview="closed"')
    expect(notice).toContain("Release branch is ready for your review and the changelog is attached.")
    expect(html).not.toContain('data-message="assistant"')
  })

  it("falls back to the default avatar when a peer has none", () => {
    showAgent({ messages: [{ ...PEER, peer: { place: "host", botId: 7, name: "Old", avatar: null } }] })

    expect(renderToStaticMarkup(<BotView />)).toContain("Message from Old")
  })

  it("shows idle auto-compaction and worker reports as minimal centered notices, never bubbles", () => {
    showAgent({ messages: [COMPACTION, REPORT] })

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-chat-notice="compaction"')
    expect(html).toContain("Compacted 12 messages after inactivity")
    expect(html).toContain("We shipped v2 and agreed on the release checklist.")
    expect(html).toContain('data-chat-notice="agent-report"')
    expect(html).toContain("builder sent a message")
    expect(html).not.toContain('data-message="user"')
    expect(html).not.toContain('data-message="assistant"')
  })

  it("shows a cleared session as a minimal centered notice without a summary", () => {
    const cleared: MessageDto = { role: "system", parts: [{ type: "text", text: "Session cleared" }], sentAtMs: 60, kind: "clear" }
    showAgent({ messages: [cleared] })

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-chat-notice="clear"')
    expect(html).toContain("Session cleared")
    expect(html).not.toContain("data-notice-preview")
    expect(html).not.toContain('data-chat-notice="compaction"')
  })

  it("keeps messages before a compaction visible but only lets the user edit the ones after it", () => {
    const owner = (id: number, value: string, sentAtMs: number): MessageDto => ({ id, role: "user", parts: [{ type: "text", text: value }], sentAtMs })
    showAgent({ messages: [owner(1, "before the boundary", 1), { ...COMPACTION, id: 2 }, owner(3, "after the boundary", 41)] })

    const html = renderToStaticMarkup(<BotView />)
    const edits = [...html.matchAll(/<button[^>]*aria-label="Edit message"[^>]*>/g)].map((match) => match[0])

    expect(html).toContain("before the boundary")
    expect(html.indexOf("before the boundary")).toBeLessThan(html.indexOf('data-chat-notice="compaction"'))
    expect(edits).toHaveLength(2)
    expect(edits[0]).toContain('disabled=""')
    expect(edits[1]).not.toContain('disabled=""')
  })

  it("streams a live reply with a stop control and a thinking state before the first part", () => {
    showAgent({ status: "streaming", live: [] }, true)
    let html = renderToStaticMarkup(<BotView />)
    expect(html).toContain("Mango is thinking")
    expect(html).toContain('aria-label="Stop response"')

    showAgent({ status: "streaming", live: [{ type: "text", text: "Working on it" }] }, true)
    html = renderToStaticMarkup(<BotView />)
    expect(html).toContain("Working on it")
    expect(html).toContain('data-bot-state="working"')
  })
})
