import { readFileSync } from "node:fs"
import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { shouldSubmitOnPromptKeyDown } from "@/bots/prompt-attachments"
import { MobileBotView } from "@/mobile/mobile-bot-view"

import { BOT_MESSAGE_SELECTION_CLASS, BotChat, BotComposer } from "./chat"
import { historyToUi, type BotUIMessage } from "./chunks"
import { clearBotDraft } from "./drafts"
import type { Bot, Effort } from "./ipc"
import {
  botsStore,
  clearCachedBotHistory,
  resetBotHistoryCache,
  setCachedBotHistory,
  shownBotStore,
} from "./store"

const TEST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Helper",
    avatar: { shape: "circle", color: "amber" },
    provider: "demo",
    model: "model-a",
    effort: "medium",
    soul: "",
    instructions: "",
  },
}

const TEST_EFFORTS: readonly Effort[] = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
]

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

const SAMPLE_HISTORY: BotUIMessage[] = [
  {
    id: "u1",
    role: "user",
    parts: [{ type: "text", text: "Explain the release notes" }],
  },
  {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "reasoning", text: "Checking changelog entries.", state: "done" },
      {
        type: "dynamic-tool",
        toolCallId: "1",
        toolName: "agents",
        input: {},
        state: "output-available",
        output: { type: "text", text: "2 active agents" },
      },
      { type: "text", text: "Release **v1.2.0** is live.\n\n```ts\nconst ok = true\n```" },
    ],
  },
  {
    id: "s1",
    role: "system",
    metadata: {
      sentAtMs: 1000,
      kind: "agent-report",
      agent: { session: 3, name: "worker-1", program: "example" },
    },
    parts: [{ type: "text", text: "Completed build checks" }],
  },
]

const botsCss = readFileSync(new URL("./bots.css", import.meta.url), "utf8")

describe("BotChat text selection and composer UX", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage())
    clearBotDraft("local", TEST_BOT.id)
    resetBotHistoryCache()
    clearCachedBotHistory("local", TEST_BOT.id)
    shownBotStore.set(null)
    botsStore.set(new Map())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("enables selectable text on message content containers and keeps UI chrome out of the selection", () => {
    const html = renderToStaticMarkup(
      <BotChat
        actions={<button type="button">Header action</button>}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={SAMPLE_HISTORY}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )

    expect(BOT_MESSAGE_SELECTION_CLASS).toBe("selectable")
    expect(html).toMatch(/class="ds-chat-thread bots-thread selectable/)
    for (const chrome of ["button", ".ds-badge", '[data-slot="chat-event"]', ".ds-code-block__header"]) {
      expect(botsCss).toMatch(new RegExp(`\\.bots-thread ${chrome.replace(/[.[\]]/g, "\\$&")}[,\\s][^}]*user-select: none`))
    }
    expect(html).toContain('class="ds-chat-message ds-chat-message--user ds-chat-message--bubble"')
    expect(html).toContain('class="ds-chat-message ds-chat-message--assistant ds-chat-message--plain"')
    expect(html).not.toMatch(/class="ds-chat-header[^"]*selectable/)
    expect(html).not.toMatch(/class="ds-composer[^"]*selectable/)
  })

  it("enables selectable text on mobile bot message containers", () => {
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: TEST_BOT, replying: false, unseenReports: 0 }],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [...TEST_EFFORTS] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: TEST_BOT.id })
    setCachedBotHistory("host", TEST_BOT.id, { messages: SAMPLE_HISTORY, replying: null })

    const html = renderToStaticMarkup(<MobileBotView onOpenDrawer={() => {}} />)
    expect(html).toContain('data-screen="mobile-bot"')
    expect(html).toMatch(/class="ds-chat-thread bots-thread selectable/)
    expect(html).toContain('class="ds-chat-message ds-chat-message--user ds-chat-message--bubble"')
    expect(html).toContain('class="ds-chat-message ds-chat-message--assistant ds-chat-message--plain"')
    expect(html).not.toMatch(/class="ds-chat-header[^"]*selectable/)
    expect(html).not.toMatch(/class="ds-composer[^"]*selectable/)
  })

  it("renders selectable text on error alerts and active replying message", () => {
    const replying = historyToUi({
      messages: [],
      replying: [{ type: "text", text: "Streaming reply" }],
    }).replying

    const html = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={replying}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )

    expect(html).toMatch(/class="ds-chat-thread [^"]*selectable[^>]*>(?:(?!ds-composer).)*Streaming reply/)
  })

  it("submits on plain Enter, keeps newline on Shift+Enter and Alt+Enter, and ignores IME composing", () => {
    expect(shouldSubmitOnPromptKeyDown({ key: "Enter", shiftKey: false, altKey: false })).toBe(true)
    expect(shouldSubmitOnPromptKeyDown({ key: "Enter", shiftKey: true, altKey: false })).toBe(false)
    expect(shouldSubmitOnPromptKeyDown({ key: "Enter", shiftKey: false, altKey: true })).toBe(false)
    expect(shouldSubmitOnPromptKeyDown({ key: "Enter", shiftKey: false, altKey: false, isComposing: true })).toBe(false)
    expect(
      shouldSubmitOnPromptKeyDown({
        key: "Enter",
        shiftKey: false,
        altKey: false,
        nativeEvent: { isComposing: true },
      }),
    ).toBe(false)
    expect(shouldSubmitOnPromptKeyDown({ key: "Process", shiftKey: false, altKey: false })).toBe(false)
  })

  it("handles composer send button disabled, enabled, stop and queue states cleanly", () => {
    const render = (overrides: Partial<ComponentProps<typeof BotComposer>>) =>
      renderToStaticMarkup(
        <BotComposer
          busy={false}
          draft=""
          history={[]}
          label="Ask"
          placeholder="Ask"
          textareaRef={{ current: null }}
          onDraftChange={() => {}}
          onSelectionChange={() => {}}
          onStop={() => {}}
          onSubmit={() => {}}
          {...overrides}
        />,
      )
    const sendDisabled = /<button[^>]*disabled=""[^>]*aria-label="Send"/

    expect(render({})).toMatch(sendDisabled)
    expect(render({ draft: "   \n  " })).toMatch(sendDisabled)

    const readyHtml = render({ draft: "Hello" })
    expect(readyHtml).toContain('aria-label="Send"')
    expect(readyHtml).not.toMatch(sendDisabled)

    const streamingHtml = render({ busy: true })
    expect(streamingHtml).toContain("ds-composer--streaming")
    expect(streamingHtml).toContain('aria-label="Stop"')
    expect(streamingHtml).not.toContain("Queue message")

    const queueHtml = render({ busy: true, draft: "Queued follow-up" })
    expect(queueHtml).toContain('aria-label="Queue message"')
    expect(queueHtml).toContain('aria-label="Stop"')
    expect(queueHtml).not.toContain("ds-composer--streaming")
  })
})
