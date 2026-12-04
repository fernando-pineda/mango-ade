import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputQueueButton,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input"
import { shouldSubmitOnPromptKeyDown } from "@/components/ai-elements/prompt-attachments"
import { MobileBotView } from "@/mobile/mobile-bot-view"

import { BOT_MESSAGE_SELECTION_CLASS, BotChat } from "./chat"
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

  it("enables select-text on message content containers while preserving select-none on UI chrome", () => {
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

    expect(BOT_MESSAGE_SELECTION_CLASS).toContain("select-text")
    expect(BOT_MESSAGE_SELECTION_CLASS).toContain("[&_button]:select-none")
    expect(BOT_MESSAGE_SELECTION_CLASS).toContain("[&_[data-slot=chat-event]]:select-none")
    expect(BOT_MESSAGE_SELECTION_CLASS).toContain("[&_.ds-code-block__header]:select-none")
    expect(BOT_MESSAGE_SELECTION_CLASS).toContain("[&_.ds-badge]:select-none")

    expect(html).toMatch(/class="ds-chat-thread [^"]*select-text/)
    expect(html).toContain('class="ds-chat-message ds-chat-message--user ds-chat-message--bubble"')
    expect(html).toContain('class="ds-chat-message ds-chat-message--assistant ds-chat-message--plain"')
    expect(html).not.toMatch(/class="ds-chat-header[^"]*select-text/)
    expect(html).not.toMatch(/class="ds-composer[^"]*select-text/)
  })

  it("enables select-text on mobile bot message containers and preserves select-none on chrome", () => {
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
    expect(html).toMatch(/class="ds-chat-thread [^"]*select-text/)
    expect(html).toContain('class="ds-chat-message ds-chat-message--user ds-chat-message--bubble"')
    expect(html).toContain('class="ds-chat-message ds-chat-message--assistant ds-chat-message--plain"')
    expect(html).not.toMatch(/class="ds-chat-header[^"]*select-text/)
    expect(html).not.toMatch(/class="ds-composer[^"]*select-text/)
    expect(html).toContain("[&amp;_.ds-code-block__header]:select-none")
    expect(html).toContain("[&amp;_[data-slot=chat-event]]:select-none")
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

    expect(html).toMatch(/class="ds-chat-thread [^"]*select-text[^>]*>(?:(?!ds-composer).)*Streaming reply/)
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

  it("handles PromptInput submit button disabled/enabled/loading states cleanly", () => {
    const emptyHtml = renderToStaticMarkup(
      <PromptInput commands={[]} value="" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputTextarea />
        <PromptInputSubmit />
      </PromptInput>,
    )
    expect(emptyHtml).toMatch(/<button[^>]*disabled=""[^>]*data-slot="prompt-input-submit"/)

    const whitespaceHtml = renderToStaticMarkup(
      <PromptInput commands={[]} value={"   \n  "} onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputTextarea />
        <PromptInputSubmit />
      </PromptInput>,
    )
    expect(whitespaceHtml).toMatch(/<button[^>]*disabled=""[^>]*data-slot="prompt-input-submit"/)

    const readyHtml = renderToStaticMarkup(
      <PromptInput commands={[]} value="Hello" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputTextarea />
        <PromptInputSubmit />
      </PromptInput>,
    )
    expect(readyHtml).toContain('data-composer-send=""')
    expect(readyHtml).not.toMatch(/<button[^>]*disabled=""[^>]*data-slot="prompt-input-submit"/)

    const submittedHtml = renderToStaticMarkup(
      <PromptInput allowSubmitWhileBusy busy commands={[]} value="" variant="pill" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputAttachButton />
        <PromptInputAttachments />
        <PromptInputTextarea />
        <PromptInputQueueButton />
        <PromptInputSubmit busy status="submitted" onStop={() => {}} />
      </PromptInput>,
    )
    expect(submittedHtml).toContain('data-composer-stop=""')
    expect(submittedHtml).toContain('aria-busy="true"')
    expect(submittedHtml).toContain('data-status="submitted"')
    expect(submittedHtml).not.toContain('data-composer-queue=""')
    expect(submittedHtml).not.toMatch(/<button[^>]*disabled=""[^>]*data-slot="prompt-input-submit"/)

    const queuePillHtml = renderToStaticMarkup(
      <PromptInput allowSubmitWhileBusy busy commands={[]} value="Queued follow-up" variant="pill" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputTextarea />
        <PromptInputQueueButton />
        <PromptInputSubmit busy status="streaming" onStop={() => {}} />
      </PromptInput>,
    )
    expect(queuePillHtml).toContain('data-composer-queue=""')
    expect(queuePillHtml).toContain("rounded-full")
    expect(queuePillHtml).toContain('data-composer-stop=""')
  })
})
