import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { BotChat } from "./chat"
import type { BotUIMessage } from "./chunks"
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

const TEST_EFFORTS: readonly Effort[] = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
]

describe("BotChat", () => {
  it("renders empty state, effort selector, and InputGroup composer when history is empty", () => {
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
    expect(html).toContain('data-slot="input-group"')
    expect(html).toContain('aria-label="Effort"')
    expect(html).toContain("Effort: Medium")
    expect(html).toContain('aria-label="Send"')
  })

  it("renders user bubbles, Trace steps, artifacts, and markdown replies", () => {
    const history: BotUIMessage[] = [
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
    const replying: BotUIMessage = {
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

  it("renders centered agent report and compaction notices without delegate or clear buttons", () => {
    const history: BotUIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "Delegate auth tests to worker-auth" }],
      },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolCallId: "1",
            toolName: "prompt_agent",
            input: { agent: 12, text: "Run auth tests and open a PR if green." },
            state: "output-available",
            output: { type: "text", text: "delegated to agent 12" },
          },
          { type: "text", text: "Delegated to worker-auth (#12). I am free for anything else." },
        ],
      },
      {
        id: "r1",
        role: "system",
        metadata: {
          sentAtMs: Date.UTC(2026, 10, 30, 15, 45),
          kind: "agent-report",
          agent: { session: 12, name: "worker-auth", program: "shell" },
        },
        parts: [{ type: "text", text: "PR #88 opened after fixing token refresh race." }],
      },
      {
        id: "c1",
        role: "system",
        metadata: { sentAtMs: Date.UTC(2026, 10, 30, 16, 20), kind: "compaction" },
        parts: [{ type: "text", text: "Compacted 6 messages after inactivity: Owner: Delegate auth tests" }],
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
    expect(html).not.toContain('aria-label="Delegate to agent"')
    expect(html).not.toContain('aria-label="Clear conversation"')
    expect(html).toContain("Delegate to agent 12")
    expect(html).toContain('data-slot="chat-event"')
    expect(html).toContain('data-event-kind="agent-report"')
    expect(html).toContain('data-agent-session="12"')
    expect(html).toContain('data-program="shell"')
    expect(html).toContain("worker-auth sent a message")
    expect(html).toContain('title="PR #88 opened after fixing token refresh race."')
    expect(html).toContain('data-event-kind="compaction"')
    expect(html).toContain("Chat auto-compacted")
    expect(html).toContain('title="Compacted 6 messages after inactivity: Owner: Delegate auth tests"')
  })
})
