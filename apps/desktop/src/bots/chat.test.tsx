import type { UIMessage } from "ai"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { BotChat } from "./chat"
import { BOT_DRAFTS_STORAGE_KEY, clearBotDraft, getBotDraft, setBotDraft } from "./drafts"
import type { Bot, Effort } from "./ipc"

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

const SECOND_BOT: Bot = {
  ...TEST_BOT,
  id: 2,
  spec: { ...TEST_BOT.spec, name: "Planner" },
}

const TEST_EFFORTS: readonly Effort[] = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
]

describe("BotChat", () => {
  beforeEach(() => {
    clearBotDraft("local", TEST_BOT.id)
    clearBotDraft("local", SECOND_BOT.id)
    localStorage.removeItem(BOT_DRAFTS_STORAGE_KEY)
  })

  it("renders empty state, effort selector, and PromptInput composer when history is empty", () => {
    const html = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(html).toContain('data-slot="empty"')
    expect(html).toContain("No messages yet")
    expect(html).toContain('data-slot="prompt-input"')
    expect(html).toContain('data-slot="prompt-input-textarea"')
    expect(html).toContain('data-slot="prompt-input-toolbar"')
    expect(html).toContain('aria-label="Attach files"')
    expect(html).toContain('aria-label="Slash commands"')
    expect(html).toContain('aria-label="Effort"')
    expect(html).toContain("Effort: Medium")
    expect(html).toContain('aria-label="Send"')
  })

  it("renders user bubbles, Trace steps, artifacts, and markdown replies", () => {
    const history: UIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "Check example.com and summarize" }],
      },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "Need to open the page first.", state: "done" },
          {
            type: "dynamic-tool",
            toolCallId: "1",
            toolName: "browser_open",
            input: { url: "https://example.com" },
            state: "output-available",
            output: { type: "text", text: "Opened https://example.com" },
          },
          {
            type: "dynamic-tool",
            toolCallId: "2",
            toolName: "show_artifact",
            input: {
              title: "Preview",
              kind: "html",
              language: null,
              content: "<p>Hello</p>",
            },
            state: "output-available",
            output: { type: "text", text: "Shown" },
          },
          { type: "text", text: "Here is the **summary**." },
        ],
      },
    ]

    const html = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={history}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(html).toContain('data-slot="message-scroller"')
    expect(html).toContain('data-slot="bubble"')
    expect(html).toContain("Check example.com and summarize")
    expect(html).toContain('data-slot="trace"')
    expect(html).toContain("Thought")
    expect(html).toContain("Open https://example.com")
    expect(html).toContain('sandbox=""')
    expect(html).toContain('data-slot="markdown"')
  })

  it("renders running trace and Stop button while watching an in-progress reply", () => {
    const replying: UIMessage = {
      id: "replying",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolCallId: "1",
          toolName: "agents",
          input: {},
          state: "input-available",
        },
      ],
    }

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
    expect(html).toContain('data-status="running"')
    expect(html).toContain("List agents")
    expect(html).toContain('aria-label="Stop"')
  })

  it("restores per-bot persisted draft when switching bots and after reloading from localStorage", async () => {
    setBotDraft("local", TEST_BOT.id, { text: "Draft for Helper", selectionStart: 6, selectionEnd: 9 })

    const botAFirst = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(botAFirst).toContain(">Draft for Helper</textarea>")

    const botB = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={SECOND_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(botB).not.toContain("Draft for Helper")
    expect(botB).toContain("></textarea>")

    const botABack = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(botABack).toContain(">Draft for Helper</textarea>")
    expect(getBotDraft("local", TEST_BOT.id)).toEqual({ text: "Draft for Helper", selectionStart: 6, selectionEnd: 9 })

    vi.resetModules()
    const reloadedChat = await import("./chat")
    const reloadedDrafts = await import("./drafts")
    const afterReload = renderToStaticMarkup(
      <reloadedChat.BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(afterReload).toContain(">Draft for Helper</textarea>")
    expect(reloadedDrafts.getBotDraft("local", TEST_BOT.id)).toEqual({
      text: "Draft for Helper",
      selectionStart: 6,
      selectionEnd: 9,
    })

    reloadedDrafts.setBotDraft("local", SECOND_BOT.id, { text: "Draft for Planner", selectionStart: 4, selectionEnd: 4 })
    reloadedDrafts.clearBotDraft("local", TEST_BOT.id)
    expect(reloadedDrafts.getBotDraft("local", TEST_BOT.id)).toEqual({ text: "" })
    expect(reloadedDrafts.getBotDraft("local", SECOND_BOT.id)).toEqual({
      text: "Draft for Planner",
      selectionStart: 4,
      selectionEnd: 4,
    })
  })

  it("renders web_search, web_fetch, and real tool_call traces", () => {
    const history: UIMessage[] = [
      {
        id: "u2",
        role: "user",
        parts: [{ type: "text", text: "Find Rust docs" }],
      },
      {
        id: "a2",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolCallId: "10",
            toolName: "web_search",
            input: { query: "Rust programming language", max_results: 5 },
            state: "output-available",
            output: { type: "text", text: "1. Rust Programming Language\n   https://rust-lang.org/" },
          },
          {
            type: "dynamic-tool",
            toolCallId: "11",
            toolName: "web_fetch",
            input: { url: "https://rust-lang.org/" },
            state: "output-available",
            output: { type: "text", text: "Title: Rust Programming Language" },
          },
          {
            type: "dynamic-tool",
            toolCallId: "12",
            toolName: "tool_call",
            input: { tool: "custom_docs", input: "{\"topic\":\"ownership\"}" },
            state: "output-available",
            output: { type: "text", text: "Ownership rules summary" },
          },
          { type: "text", text: "Found the official Rust documentation." },
        ],
      },
    ]

    const html = renderToStaticMarkup(
      <BotChat
        actions={null}
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={history}
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        place="local"
        onEffortChange={() => {}}
      />,
    )
    expect(html).toContain('Search &quot;Rust programming language&quot;')
    expect(html).toContain("Fetch https://rust-lang.org/")
    expect(html).toContain("custom_docs")
    expect(html).toContain("Found the official Rust documentation.")
  })
})
