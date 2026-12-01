import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  MessageScroller,
  MessageScrollerAutoEnd,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"

import { BotStatusAvatar, avatarToIndicatorState } from "./bot-avatar"
import { BotView } from "./bot-view"
import { BotChat } from "./chat"
import { historyToUi, type BotUIMessage } from "./chunks"
import { BOT_DRAFTS_STORAGE_KEY, clearBotDraft, getBotDraft, setBotDraft } from "./drafts"
import type { DynamicToolUIPart } from "ai"
import type { Bot, Effort } from "./ipc"
import { AssistantParts, ToolGroupRow } from "./parts"
import { BotQueuePanel } from "./queue-panel"
import {
  botsStore,
  clearCachedBotHistory,
  dispatchBotReport,
  getCachedBotHistory,
  resetBotHistoryCache,
  resolveBotAvatarState,
  setCachedBotHistory,
  setLiveBotAvatarState,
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
    turn_reminder: "",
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

describe("BotChat", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage())
    clearBotDraft("local", TEST_BOT.id)
    clearBotDraft("local", SECOND_BOT.id)
    resetBotHistoryCache()
    clearCachedBotHistory("local", TEST_BOT.id)
    setLiveBotAvatarState("local", TEST_BOT.id, null)
    localStorage.removeItem(BOT_DRAFTS_STORAGE_KEY)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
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
    expect(html).toContain('placeholder="Ask Helper"')
    expect(html).toContain('aria-label="Ask Helper"')
    expect(html).toContain('aria-label="Attach files"')
    expect(html).toContain('aria-label="Thinking level"')
    expect(html).toContain("Medium")
    expect(html).toContain('aria-label="Voice input"')
    expect(html).toContain("disabled")
    expect(html).not.toContain('aria-label="Send"')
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
    const history: BotUIMessage[] = [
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

  it("renders user image thumbnails inside the user bubble instead of [Attached file:] text", () => {
    const history: BotUIMessage[] = [
      {
        id: "u-img",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/png", filename: "bug.png", url: "data:image/png;base64,AQID" },
          { type: "text", text: "Look at this screenshot" },
        ],
      },
      {
        id: "u-img-only",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/jpeg", filename: "only.jpg", url: "data:image/jpeg;base64,BAUG" },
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
    expect(html).toContain("data:image/png;base64,AQID")
    expect(html).toContain("data:image/jpeg;base64,BAUG")
    expect(html).toContain('data-user-image=""')
    expect(html).toContain("Look at this screenshot")
    expect(html).not.toContain("[Attached file:")
  })

  it("renders attached videos in user messages with playable video controls and metadata", async () => {
    const { UserMessageContent } = await import("./user-message-content")
    const message: BotUIMessage = {
      id: "u-vid",
      role: "user",
      parts: [
        {
          type: "file",
          mediaType: "video/mp4",
          filename: "repro-bug.mp4",
          url: "data:video/mp4;base64,AAAAGGZ0eXA=",
        },
        { type: "text", text: "Check this recording" },
      ],
    }

    const html = renderToStaticMarkup(<UserMessageContent message={message} />)
    expect(html).toContain('data-user-video=""')
    expect(html).toContain("<video")
    expect(html).toContain("controls")
    expect(html).toContain('preload="metadata"')
    expect(html).toContain("data:video/mp4;base64,AAAAGGZ0eXA=")
    expect(html).toContain("repro-bug.mp4")
    expect(html).toContain("8 B")
    expect(html).toContain("MP4")
    expect(html).toContain("Check this recording")
    expect(html).not.toContain("[Attached file:")
  })

  it("renders a video thumbnail chip in PromptInputAttachment", async () => {
    const { PromptInput, PromptInputAttachment } = await import("@/components/ai-elements/prompt-input")
    const videoFile = new File([new Uint8Array([0, 0, 0, 24])], "screen-capture.mp4", { type: "video/mp4" })
    const html = renderToStaticMarkup(
      <PromptInput commands={[]} value="" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputAttachment
          data={{
            id: "v-1",
            name: "screen-capture.mp4",
            mediaType: "video/mp4",
            size: 1_536_000,
            url: "blob:http://localhost/screen-capture",
            file: videoFile,
          }}
        />
      </PromptInput>,
    )
    expect(html).toContain('data-attachment-kind="video"')
    expect(html).toContain("<video")
    expect(html).toContain("blob:http://localhost/screen-capture")
    expect(html).toContain("screen-capture.mp4")
    expect(html).toContain("1.5 MB")
  })

  it("prepares pasted/attached images as FileUIParts without [Attached file:] text and allows image-only sends", async () => {
    const { prepareBotMessagePayload } = await import("@/components/ai-elements/prompt-attachments")
    const pngBytes = new Uint8Array([137, 80, 78, 71])
    const file = new File([pngBytes], "paste.png", { type: "image/png" })
    const result = await prepareBotMessagePayload("", [
      {
        id: "1",
        name: "paste.png",
        mediaType: "image/png",
        size: pngBytes.byteLength,
        url: "blob:http://localhost/1",
        file,
      },
    ])
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.text).toBe("")
    expect(result.files).toEqual([
      {
        type: "file",
        mediaType: "image/png",
        filename: "paste.png",
        url: "data:image/png;base64,iVBORw==",
      },
    ])
  })

  it("composes PromptInputSubmit onStop with TooltipTrigger onClick without overwriting stop", async () => {
    const { composeSubmitClick, PromptInput, PromptInputSubmit } = await import("@/components/ai-elements/prompt-input")
    const { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } = await import("@/components/ui/tooltip")
    const onStop = vi.fn()
    const tooltipOnClick = vi.fn()
    const preventDefault = vi.fn()
    const handler = composeSubmitClick(true, onStop, tooltipOnClick)
    handler({ preventDefault })
    expect(tooltipOnClick).toHaveBeenCalledTimes(1)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)

    const html = renderToStaticMarkup(
      <TooltipProvider>
        <PromptInput busy commands={[]} value="" onSubmit={() => {}} onValueChange={() => {}}>
          <Tooltip>
            <TooltipTrigger
              render={
                <PromptInputSubmit
                  busy
                  status="streaming"
                  onClick={tooltipOnClick}
                  onStop={onStop}
                />
              }
            />
            <TooltipContent>
              <p>Stop</p>
            </TooltipContent>
          </Tooltip>
        </PromptInput>
      </TooltipProvider>,
    )
    expect(html).toContain('data-composer-stop=""')
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="Stop"')
  })

  it("renders ImageLightboxBody with full-size image and English close button", async () => {
    const { Dialog } = await import("@/components/ui/dialog")
    const { ImageLightboxBody } = await import("./user-message-content")
    const html = renderToStaticMarkup(
      <Dialog open>
        <ImageLightboxBody image={{ url: "data:image/png;base64,AQID", alt: "bug.png" }} />
      </Dialog>,
    )
    expect(html).toContain("bug.png")
    expect(html).toContain("data:image/png;base64,AQID")
    expect(html).toContain('aria-label="Close image preview"')
  })

  it("renders create_agent trace summary in English", () => {
    const history: BotUIMessage[] = [
      {
        id: "a-create",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolCallId: "11",
            toolName: "create_agent",
            input: {
              agent_name: "api-worker",
              program: "demo-agent",
              args: [],
              cwd: "/tmp/work",
              parent: null,
              prompt: null,
            },
            state: "output-available",
            output: { type: "text", text: "created agent 15" },
          },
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
    expect(html).toContain("Create agent api-worker (demo-agent)")
  })

  it("renders MessageScrollerItem without content-visibility auto so initial bottom scroll height is exact", () => {
    const history: BotUIMessage[] = Array.from({ length: 30 }, (_, index) => ({
      id: `m-${String(index)}`,
      role: index % 2 === 0 ? "user" : "assistant",
      parts: [{ type: "text", text: `Message ${String(index + 1)}` }],
    }))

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
    expect(html).toContain('data-slot="message-scroller-item"')
    expect(html).not.toContain("[content-visibility:auto]")
    expect(html).not.toContain("[contain-intrinsic-size:auto_10rem]")
  })

  it("caches per-bot history and updates cache on bot-report", () => {
    const initial: BotUIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }]
    setCachedBotHistory("local", TEST_BOT.id, { messages: initial, replying: null })
    expect(getCachedBotHistory("local", TEST_BOT.id)?.messages).toHaveLength(1)

    dispatchBotReport({
      place: "local",
      bot: TEST_BOT.id,
      message: {
        role: "system",
        kind: "agent-report",
        agent: { session: 5, name: "worker-1", program: "shell" },
        parts: [{ type: "text", text: "Done" }],
        sentAtMs: 5000,
      },
    })
    const updated = getCachedBotHistory("local", TEST_BOT.id)
    expect(updated?.messages).toHaveLength(2)
    expect(updated?.messages[1]?.role).toBe("system")
  })

  it("renders BotQueuePanel with FIFO items, Pause/Resume, Clear all, and Queue button while busy", async () => {
    const { PromptInput, PromptInputQueueButton, PromptInputSubmit } = await import(
      "@/components/ai-elements/prompt-input"
    )
    const activeHtml = renderToStaticMarkup(
      <BotQueuePanel
        queue={{
          paused: false,
          items: [
            { id: "q1", text: "First queued", files: [], queuedAtMs: 1 },
            {
              id: "q2",
              text: "Second queued",
              files: [{ type: "file", mediaType: "image/png", filename: "img.png", url: "data:image/png;base64,AQID" }],
              queuedAtMs: 2,
            },
          ],
        }}
        onClear={() => {}}
        onPause={() => {}}
        onRemoveItem={() => {}}
        onResume={() => {}}
      />,
    )
    expect(activeHtml).toContain("Queued (2)")
    expect(activeHtml).toContain("Pause")
    expect(activeHtml).toContain("Clear all")
    expect(activeHtml).toContain("First queued")
    expect(activeHtml).toContain("Second queued")
    expect(activeHtml).toContain("1 image")

    const pausedHtml = renderToStaticMarkup(
      <BotQueuePanel
        queue={{ paused: true, items: [{ id: "q1", text: "Paused msg", files: [], queuedAtMs: 1 }] }}
        onClear={() => {}}
        onPause={() => {}}
        onRemoveItem={() => {}}
        onResume={() => {}}
      />,
    )
    expect(pausedHtml).toContain("Paused")
    expect(pausedHtml).toContain("Resume")

    const busyComposerHtml = renderToStaticMarkup(
      <PromptInput allowSubmitWhileBusy busy commands={[]} value="Next follow-up" onSubmit={() => {}} onValueChange={() => {}}>
        <PromptInputQueueButton />
        <PromptInputSubmit busy status="streaming" onStop={() => {}} />
      </PromptInput>,
    )
    expect(busyComposerHtml).toContain('data-composer-queue=""')
    expect(busyComposerHtml).toContain("Queue")
    expect(busyComposerHtml).toContain('data-composer-stop=""')
    expect(busyComposerHtml).toContain('aria-label="Stop"')
  })

  it("shares working avatar state between chat top bar and sidebar indicator", () => {
    expect(resolveBotAvatarState("local", TEST_BOT.id, false)).toBe("idle")
    setLiveBotAvatarState("local", TEST_BOT.id, "thinking")
    expect(resolveBotAvatarState("local", TEST_BOT.id, false)).toBe("thinking")
    expect(avatarToIndicatorState("thinking")).toBe("working")

    const workingHtml = renderToStaticMarkup(
      <BotStatusAvatar avatar={TEST_BOT.spec.avatar} size={18} state="thinking" stillWhenIdle />,
    )
    expect(workingHtml).toContain('data-bot-avatar-state="thinking"')
    expect(workingHtml).toContain('data-bot-working-ring=""')

    setLiveBotAvatarState("local", TEST_BOT.id, null)
    expect(resolveBotAvatarState("local", TEST_BOT.id, false)).toBe("idle")
    const idleHtml = renderToStaticMarkup(
      <BotStatusAvatar avatar={TEST_BOT.spec.avatar} size={18} state="idle" stillWhenIdle />,
    )
    expect(idleHtml).toContain('data-bot-avatar-state="idle"')
    expect(idleHtml).not.toContain('data-bot-working-ring=""')
  })
})

describe("BotView history cache rendering", () => {
  beforeEach(() => {
    resetBotHistoryCache()
    shownBotStore.set(null)
    botsStore.set(new Map())
  })

  it("shows Loading only for cold cache and renders cached messages immediately when switching across Mac and VPS bots", () => {
    const macBot = { ...TEST_BOT, id: 1, spec: { ...TEST_BOT.spec, name: "MacBot" } }
    const vpsBot = { ...TEST_BOT, id: 1, spec: { ...TEST_BOT.spec, name: "VpsBot" } }
    const coldBot = { ...SECOND_BOT, id: 2, spec: { ...TEST_BOT.spec, name: "ColdVpsBot" } }

    botsStore.set(
      new Map([
        [
          "local",
          {
            bots: [{ bot: macBot, replying: false, unseenReports: 0 }],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [...TEST_EFFORTS] }],
            error: null,
            providersError: null,
          },
        ],
        [
          "host",
          {
            bots: [
              { bot: vpsBot, replying: false, unseenReports: 0 },
              { bot: coldBot, replying: false, unseenReports: 0 },
            ],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [...TEST_EFFORTS] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )

    shownBotStore.set({ place: "host", bot: 2 })
    const coldHtml = renderToStaticMarkup(<BotView />)
    expect(coldHtml).toContain("Loading…")

    setCachedBotHistory(
      "local",
      1,
      historyToUi({
        messages: [{ role: "assistant", parts: [{ type: "text", text: "Mac cached message" }], sentAtMs: 1000 }],
        replying: null,
      }),
    )
    setCachedBotHistory(
      "host",
      1,
      historyToUi({
        messages: [{ role: "assistant", parts: [{ type: "text", text: "VPS cached message" }], sentAtMs: 2000 }],
        replying: null,
      }),
    )

    shownBotStore.set({ place: "local", bot: 1 })
    const macHtml = renderToStaticMarkup(<BotView />)
    expect(macHtml).toContain("Mac cached message")
    expect(macHtml).not.toContain("Loading…")

    shownBotStore.set({ place: "host", bot: 1 })
    const vpsHtml = renderToStaticMarkup(<BotView />)
    expect(vpsHtml).toContain("VPS cached message")
    expect(vpsHtml).not.toContain("Loading…")

    shownBotStore.set({ place: "local", bot: 1 })
    const backToMacHtml = renderToStaticMarkup(<BotView />)
    expect(backToMacHtml).toContain("Mac cached message")
    expect(backToMacHtml).not.toContain("Loading…")
  })


  it("shows Send button when draft text is present and keeps it hidden when empty or whitespace-only", () => {
    setBotDraft("local", TEST_BOT.id, { text: "   ", selectionStart: 3, selectionEnd: 3 })
    const whitespaceHtml = renderToStaticMarkup(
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
    expect(whitespaceHtml).not.toContain('aria-label="Send"')

    setBotDraft("local", SECOND_BOT.id, { text: "Check build status", selectionStart: 18, selectionEnd: 18 })
    const typedHtml = renderToStaticMarkup(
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
    expect(typedHtml).toContain('placeholder="Ask Planner"')
    expect(typedHtml).toContain('aria-label="Send"')
    expect(typedHtml).toContain('data-composer-send=""')
  })

  it("maps effort choices with Gemini-style descriptions and renders checked ThinkingLevelMenuItems", async () => {
    const { DropdownMenu } = await import("@/components/ui/dropdown-menu")
    const { DEFAULT_EFFORT, effortChoices } = await import("./effort")
    const { ThinkingLevelMenuItems } = await import("./thinking-menu")

    const choices = effortChoices(TEST_EFFORTS, "medium")
    expect(choices).toEqual([
      { value: DEFAULT_EFFORT, label: "Default", description: "Balanced default" },
      { value: "low", label: "Low", description: "Fast and efficient" },
      { value: "medium", label: "Medium", description: "Balanced depth" },
      { value: "high", label: "High", description: "Extra thorough" },
    ])

    const html = renderToStaticMarkup(
      <DropdownMenu open>
        <ThinkingLevelMenuItems choices={choices} value="medium" onChange={() => {}} />
      </DropdownMenu>,
    )
    expect(html).toContain("Thinking level")
    expect(html).toContain("Default")
    expect(html).toContain("Balanced default")
    expect(html).toContain("Low")
    expect(html).toContain("Fast and efficient")
    expect(html).toContain("Medium")
    expect(html).toContain("Balanced depth")
    expect(html).toContain("High")
    expect(html).toContain("Extra thorough")
    expect(html).toContain('data-effort-option="medium"')
    expect(html).toContain('aria-checked="true"')
  })

  it("renders slash command menu when typing / in BotChat", () => {
    setBotDraft("local", TEST_BOT.id, { text: "/", selectionStart: 1, selectionEnd: 1 })
    const allCommandsHtml = renderToStaticMarkup(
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
    expect(allCommandsHtml).toContain('data-slot="prompt-input-slash-menu"')
    expect(allCommandsHtml).toContain('data-slash-command="agents"')
    expect(allCommandsHtml).toContain('data-slash-command="status"')
    expect(allCommandsHtml).toContain('data-slash-command="summarize"')
    expect(allCommandsHtml).toContain('data-slash-command="help"')

    setBotDraft("local", TEST_BOT.id, { text: "/ag", selectionStart: 3, selectionEnd: 3 })
    const filteredHtml = renderToStaticMarkup(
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
    expect(filteredHtml).toContain('data-slash-command="agents"')
    expect(filteredHtml).not.toContain('data-slash-command="help"')
  })
})

type ScrollDomHarness = {
  container: HTMLElement
  flushAnimationFrames: () => Promise<void>
  dispatch: (target: unknown, type: string, init?: Record<string, unknown>) => void
  findBySlot: (slot: string) => MockElement | null
}

type MockElement = {
  nodeType: number
  tagName: string
  ownerDocument: unknown
  parentElement: MockElement | null
  childNodes: MockElement[]
  children: MockElement[]
  attributes: Map<string, string>
  dataset: Record<string, string>
  style: Record<string, string>
  hidden: boolean
  tabIndex: number
  scrollTop: number
  clientHeight: number
  readonly scrollHeight: number
  isConnected: boolean
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  toggleAttribute: (name: string, force?: boolean) => boolean
  hasAttribute: (name: string) => boolean
  addEventListener: (type: string, listener: (event: Record<string, unknown>) => void, options?: boolean | AddEventListenerOptions) => void
  removeEventListener: (type: string, listener: (event: Record<string, unknown>) => void, options?: boolean | EventListenerOptions) => void
  dispatchEvent: (event: Record<string, unknown>) => boolean
  appendChild: (node: MockElement) => MockElement
  removeChild: (node: MockElement) => MockElement
  insertBefore: (node: MockElement, ref: MockElement | null) => MockElement
  contains: (node: unknown) => boolean
  querySelector: (selector: string) => MockElement | null
  getBoundingClientRect: () => { top: number; bottom: number; left: number; right: number; width: number; height: number }
  scrollTo: (options: ScrollToOptions | number, y?: number) => void
  blur: () => void
  focus: () => void
}

function toCamelCase(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function createScrollDomHarness(viewportHeight = 300, itemHeight = 100): ScrollDomHarness {
  const rafQueue = new Map<number, FrameRequestCallback>()
  let nextRaf = 1
  const mutationObservers: Array<{ target: MockElement; callback: MutationCallback; options: MutationObserverInit }> = []
  const resizeObservers: Array<{ targets: Set<MockElement>; callback: ResizeObserverCallback }> = []
  const pendingMutations = new Set<{ target: MockElement; callback: MutationCallback; options: MutationObserverInit }>()
  let queuedMicrotask = false

  const notifyMutationObservers = (mutatedTarget: MockElement) => {
    for (const observer of mutationObservers) {
      if (observer.target === mutatedTarget || (observer.options.subtree && observer.target.contains(mutatedTarget))) {
        pendingMutations.add(observer)
      }
    }
    if (queuedMicrotask || pendingMutations.size === 0) return
    queuedMicrotask = true
    queueMicrotask(() => {
      queuedMicrotask = false
      const toRun = [...pendingMutations]
      pendingMutations.clear()
      for (const observer of toRun) {
        observer.callback([], observer as unknown as MutationObserver)
      }
    })
  }

  class MockMutationObserver {
    callback: MutationCallback
    constructor(callback: MutationCallback) {
      this.callback = callback
    }
    observe(target: MockElement, options: MutationObserverInit = {}) {
      mutationObservers.push({ target, callback: this.callback, options })
    }
    disconnect() {
      for (let i = mutationObservers.length - 1; i >= 0; i--) {
        if (mutationObservers[i]?.callback === this.callback) mutationObservers.splice(i, 1)
      }
    }
    takeRecords() {
      return []
    }
  }

  class MockResizeObserver {
    callback: ResizeObserverCallback
    targets = new Set<MockElement>()
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      resizeObservers.push({ targets: this.targets, callback: this.callback })
    }
    observe(target: MockElement) {
      this.targets.add(target)
    }
    unobserve(target: MockElement) {
      this.targets.delete(target)
    }
    disconnect() {
      this.targets.clear()
      for (let i = resizeObservers.length - 1; i >= 0; i--) {
        if (resizeObservers[i]?.callback === this.callback) resizeObservers.splice(i, 1)
      }
    }
  }

  function MockHTMLElement() {}

  const win = {
    event: undefined,
    addEventListener: () => {},
    removeEventListener: () => {},
    HTMLIFrameElement: function FakeIFrame() {},
    HTMLElement: MockHTMLElement,
    getComputedStyle: () => ({
      paddingBlockStart: "0px",
      paddingTop: "0px",
      paddingBlockEnd: "0px",
      paddingBottom: "0px",
      rowGap: "0px",
      gap: "0px",
    }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRaf++
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id)
    },
    setTimeout,
    clearTimeout,
  }

  const doc: Record<string, unknown> = {
    defaultView: win,
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  }

  const computeContentHeight = (content: MockElement): number => {
    let total = 0
    for (const child of content.children) {
      if (child.hasAttribute("data-message-scroller-spacer")) {
        if (!child.hidden) {
          const parsed = Number.parseFloat(child.style.height || "0")
          if (Number.isFinite(parsed)) total += parsed
        }
        continue
      }
      total += itemHeight
    }
    return total
  }

  const findSlot = (root: MockElement, slot: string): MockElement | null => {
    if (root.getAttribute("data-slot") === slot) return root
    for (const child of root.children) {
      const hit = findSlot(child, slot)
      if (hit) return hit
    }
    return null
  }

  const createEl = (tag: string): MockElement => {
    const bubbleListeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
    const captureListeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
    const dataset: Record<string, string> = {}
    const el = Object.assign(new (MockHTMLElement as unknown as new () => object)(), {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      parentElement: null,
      childNodes: [],
      children: [],
      attributes: new Map<string, string>(),
      dataset,
      style: {},
      hidden: false,
      tabIndex: 0,
      scrollTop: 0,
      clientHeight: viewportHeight,
      scrollHeight: viewportHeight,
      isConnected: true,
      setAttribute(name: string, value: string) {
        el.attributes.set(name, value)
        if (name.startsWith("data-")) el.dataset[toCamelCase(name)] = value
      },
      getAttribute(name: string) {
        return el.attributes.get(name) ?? null
      },
      removeAttribute(name: string) {
        el.attributes.delete(name)
        if (name.startsWith("data-")) {
          const key = toCamelCase(name)
          el.dataset = Object.fromEntries(Object.entries(el.dataset).filter(([k]) => k !== key))
        }
      },
      toggleAttribute(name: string, force?: boolean) {
        const has = el.attributes.has(name)
        const next = force ?? !has
        if (next) el.setAttribute(name, "")
        else el.removeAttribute(name)
        return next
      },
      hasAttribute(name: string) {
        return el.attributes.has(name)
      },
      addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: boolean | AddEventListenerOptions) {
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
        const map = capture ? captureListeners : bubbleListeners
        let set = map.get(type)
        if (!set) {
          set = new Set()
          map.set(type, set)
        }
        set.add(listener)
      },
      removeEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: boolean | EventListenerOptions) {
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
        const map = capture ? captureListeners : bubbleListeners
        map.get(type)?.delete(listener)
      },
      dispatchEvent(event: Record<string, unknown>) {
        const setEventProp = (key: string, value: unknown) => {
          Object.defineProperty(event, key, { configurable: true, writable: true, value })
        }
        if (event.target == null) setEventProp("target", el)
        const path: MockElement[] = []
        let cur: MockElement | null = el
        while (cur) {
          path.push(cur)
          cur = cur.parentElement
        }
        const type = String(event.type)
        for (let i = path.length - 1; i >= 0; i--) {
          const node = path[i]
          if (!node) continue
          setEventProp("currentTarget", node)
          const set = (node as unknown as { __captureListeners: Map<string, Set<(e: Record<string, unknown>) => void>> }).__captureListeners.get(type)
          if (set) for (const listener of [...set]) listener(event)
        }
        const loopEnd = event.bubbles === false ? 1 : path.length
        for (let i = 0; i < loopEnd; i++) {
          const node = path[i]
          if (!node) continue
          setEventProp("currentTarget", node)
          const set = (node as unknown as { __bubbleListeners: Map<string, Set<(e: Record<string, unknown>) => void>> }).__bubbleListeners.get(type)
          if (set) for (const listener of [...set]) listener(event)
        }
        return !event.defaultPrevented
      },
      appendChild(node: MockElement) {
        if (node.parentElement) node.parentElement.removeChild(node)
        node.parentElement = el
        el.childNodes.push(node)
        if (node.nodeType === 1) el.children.push(node)
        notifyMutationObservers(el)
        return node
      },
      removeChild(node: MockElement) {
        el.childNodes = el.childNodes.filter((n) => n !== node)
        el.children = el.children.filter((n) => n !== node)
        node.parentElement = null
        notifyMutationObservers(el)
        return node
      },
      insertBefore(node: MockElement, ref: MockElement | null) {
        if (node.parentElement) node.parentElement.removeChild(node)
        node.parentElement = el
        const idx = ref ? el.childNodes.indexOf(ref) : -1
        if (idx === -1) el.childNodes.push(node)
        else el.childNodes.splice(idx, 0, node)
        if (node.nodeType === 1) {
          const elIdx = ref ? el.children.indexOf(ref) : -1
          if (elIdx === -1) el.children.push(node)
          else el.children.splice(elIdx, 0, node)
        }
        notifyMutationObservers(el)
        return node
      },
      contains(node: unknown) {
        if (node === el) return true
        for (const child of el.children) {
          if (child.contains(node)) return true
        }
        return false
      },
      querySelector(selector: string) {
        if (selector === "[data-message-scroller-spacer]") {
          for (const child of el.children) {
            if (child.hasAttribute("data-message-scroller-spacer")) return child
            const nested = child.querySelector(selector)
            if (nested) return nested
          }
        }
        return null
      },
      getBoundingClientRect() {
        const slot = el.getAttribute("data-slot")
        if (slot === "message-scroller-viewport") {
          return { top: 0, bottom: viewportHeight, left: 0, right: 400, width: 400, height: viewportHeight }
        }
        if (slot === "message-scroller-item") {
          const content = el.parentElement
          const viewport = content?.parentElement
          const scrollTop = viewport?.scrollTop ?? 0
          const items = content ? content.children.filter((c) => !c.hasAttribute("data-message-scroller-spacer")) : []
          const idx = items.indexOf(el)
          const top = idx * itemHeight - scrollTop
          return { top, bottom: top + itemHeight, left: 0, right: 400, width: 400, height: itemHeight }
        }
        return { top: 0, bottom: 0, left: 0, right: 400, width: 400, height: 0 }
      },
      scrollTo(options: ScrollToOptions | number, y?: number) {
        const nextTop = typeof options === "number" ? (y ?? 0) : (options.top ?? el.scrollTop)
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
        el.scrollTop = Math.max(0, Math.min(nextTop, maxTop))
      },
      blur: () => {},
      focus: () => {},
    }) as unknown as MockElement
    Object.assign(el, { __bubbleListeners: bubbleListeners, __captureListeners: captureListeners })
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      get() {
        if (el.getAttribute("data-slot") === "message-scroller-viewport") {
          const content = findSlot(el, "message-scroller-content")
          return content ? Math.max(viewportHeight, computeContentHeight(content)) : viewportHeight
        }
        return itemHeight
      },
    })
    return el
  }

  doc.createElement = createEl
  doc.createElementNS = (_ns: string, tag: string) => createEl(tag)
  doc.createTextNode = (value: string) =>
    ({
      nodeType: 3,
      nodeValue: value,
      parentElement: null,
      childNodes: [],
      children: [],
    }) as unknown as MockElement
  doc.createComment = (value: string) =>
    ({
      nodeType: 8,
      nodeValue: value,
      parentElement: null,
      childNodes: [],
      children: [],
    }) as unknown as MockElement

  const container = createEl("div")

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("HTMLElement", MockHTMLElement)
  vi.stubGlobal("MutationObserver", MockMutationObserver)
  vi.stubGlobal("ResizeObserver", MockResizeObserver)
  vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame)
  vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame)
  vi.stubGlobal("getComputedStyle", win.getComputedStyle)

  return {
    container: container as unknown as HTMLElement,
    flushAnimationFrames: async () => {
      await act(async () => {
        await Promise.resolve()
        const entries = [...rafQueue.entries()]
        rafQueue.clear()
        for (const [, cb] of entries) cb(performance.now())
        await Promise.resolve()
      })
    },
    dispatch: (target: unknown, type: string, init: Record<string, unknown> = {}) => {
      const node = target as MockElement
      const event: Record<string, unknown> = {
        type,
        bubbles: true,
        cancelable: true,
        defaultPrevented: false,
        preventDefault() {
          event.defaultPrevented = true
        },
        ...init,
      }
      node.dispatchEvent(event)
    },
    findBySlot: (slot: string) => findSlot(container, slot),
  }
}

describe("MessageScroller sticky-to-bottom", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("starts stuck to the bottom, pins incoming updates, unsticks on upward scroll, re-sticks near bottom, and re-sticks on button click", async () => {
    const harness = createScrollDomHarness(300, 100)
    const root = createRoot(harness.container)

    type ItemSpec = { id: string; text: string; scrollAnchor?: boolean }
    const renderScroller = async (items: ItemSpec[]) => {
      await act(async () => {
        root.render(
          <MessageScrollerProvider autoScroll>
            <MessageScroller>
              <MessageScrollerAutoEnd />
              <MessageScrollerViewport>
                <MessageScrollerContent>
                  {items.map((item) => (
                    <MessageScrollerItem key={item.id} messageId={item.id} scrollAnchor={item.scrollAnchor}>
                      {item.text}
                    </MessageScrollerItem>
                  ))}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>,
        )
        await Promise.resolve()
      })
      await harness.flushAnimationFrames()
    }

    const initial: ItemSpec[] = Array.from({ length: 10 }, (_, index) => ({
      id: `m-${String(index)}`,
      text: `Message ${String(index)}`,
      scrollAnchor: index % 2 === 0,
    }))
    await renderScroller(initial)

    const viewport = harness.findBySlot("message-scroller-viewport")
    const button = harness.findBySlot("message-scroller-button")
    if (!viewport || !button) throw new Error("Expected scroller viewport and button")
    expect(viewport.scrollTop).toBe(700)
    expect(button.getAttribute("data-active")).toBe("false")

    const withNewUserAndReply: ItemSpec[] = [
      ...initial,
      { id: "u-new", text: "User asks", scrollAnchor: true },
      { id: "a-new", text: "Streaming chunk 1" },
    ]
    await renderScroller(withNewUserAndReply)
    expect(viewport.scrollTop).toBe(900)
    expect(button.getAttribute("data-active")).toBe("false")

    const settled: ItemSpec[] = withNewUserAndReply.map((item, idx) => ({
      ...item,
      id: `stored-${String(idx)}`,
    }))
    await renderScroller(settled)
    expect(viewport.scrollTop).toBe(900)

    await act(async () => {
      harness.dispatch(viewport, "wheel", { deltaY: -120 })
      viewport.scrollTop = 400
      harness.dispatch(viewport, "scroll")
      await Promise.resolve()
    })
    await harness.flushAnimationFrames()
    expect(button.getAttribute("data-active")).toBe("true")
    expect(viewport.scrollTop).toBe(400)

    await renderScroller([
      ...settled,
      { id: "u-while-up", text: "Queued prompt while scrolled up", scrollAnchor: true },
      { id: "a-while-up", text: "Reply while scrolled up" },
    ])
    expect(viewport.scrollTop).toBe(400)
    expect(button.getAttribute("data-active")).toBe("true")

    await act(async () => {
      harness.dispatch(button, "click")
      await Promise.resolve()
    })
    await harness.flushAnimationFrames()
    expect(viewport.scrollTop).toBe(1100)
    expect(button.getAttribute("data-active")).toBe("false")

    await renderScroller([
      ...settled,
      { id: "u-while-up", text: "Queued prompt while scrolled up", scrollAnchor: true },
      { id: "a-while-up", text: "Reply while scrolled up" },
      { id: "a-final", text: "Final message" },
    ])
    expect(viewport.scrollTop).toBe(1200)

    await act(async () => {
      viewport.scrollTop = 600
      harness.dispatch(viewport, "scroll")
      await Promise.resolve()
    })
    await harness.flushAnimationFrames()
    expect(button.getAttribute("data-active")).toBe("true")

    await act(async () => {
      viewport.scrollTop = 1192
      harness.dispatch(viewport, "scroll")
      await Promise.resolve()
    })
    await harness.flushAnimationFrames()
    expect(button.getAttribute("data-active")).toBe("false")

    await renderScroller([
      ...settled,
      { id: "u-while-up", text: "Queued prompt while scrolled up", scrollAnchor: true },
      { id: "a-while-up", text: "Reply while scrolled up" },
      { id: "a-final", text: "Final message" },
      { id: "a-after-restick", text: "After manual restick" },
    ])
    expect(viewport.scrollTop).toBe(1300)

    await act(async () => {
      harness.dispatch(viewport, "keydown", { key: "ArrowUp" })
      viewport.scrollTop = 700
      harness.dispatch(viewport, "scroll")
      await Promise.resolve()
    })
    await harness.flushAnimationFrames()
    expect(button.getAttribute("data-active")).toBe("true")

    await renderScroller([
      ...settled,
      { id: "u-while-up", text: "Queued prompt while scrolled up", scrollAnchor: true },
      { id: "a-while-up", text: "Reply while scrolled up" },
      { id: "a-final", text: "Final message" },
      { id: "a-after-restick", text: "After manual restick" },
      { id: "a-after-arrow-up", text: "After arrow up" },
    ])
    expect(viewport.scrollTop).toBe(700)
    expect(harness.findBySlot("message-scroller-item")?.getAttribute("data-scroll-anchor")).toBe("true")

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })
  })
})

function bashPart(
  id: string,
  command: string,
  state: "output-available" | "input-available" | "output-error" | "output-denied" = "output-available",
  detail = "ok",
): DynamicToolUIPart {
  const input = { tool: "bash", input: JSON.stringify({ command }) }
  if (state === "input-available") {
    return { type: "dynamic-tool", toolCallId: id, toolName: "tool_call", input, state }
  }
  if (state === "output-error") {
    return { type: "dynamic-tool", toolCallId: id, toolName: "tool_call", input, state, errorText: detail }
  }
  if (state === "output-denied") {
    return {
      type: "dynamic-tool",
      toolCallId: id,
      toolName: "tool_call",
      input,
      state,
      approval: { id: `approval-${id}`, approved: false },
    }
  }
  return {
    type: "dynamic-tool",
    toolCallId: id,
    toolName: "tool_call",
    input,
    state,
    output: { type: "text", text: detail },
  }
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

describe("AssistantParts repeated tool collapsing", () => {
  it("collapses N consecutive identical completed tool calls into one row with counter and splits distinct tool names", () => {
    const parts: DynamicToolUIPart[] = [
      ...Array.from({ length: 7 }, (_, index) => bashPart(String(index + 1), `cmd-${String(index + 1)}`)),
      {
        type: "dynamic-tool",
        toolCallId: "8",
        toolName: "tool_call",
        input: { tool: "read_file", input: '{"path":"a.ts"}' },
        state: "output-available",
        output: { type: "text", text: "a" },
      },
      {
        type: "dynamic-tool",
        toolCallId: "9",
        toolName: "tool_call",
        input: { tool: "read_file", input: '{"path":"b.ts"}' },
        state: "output-available",
        output: { type: "text", text: "b" },
      },
    ]

    const html = renderToStaticMarkup(<AssistantParts parts={parts} streaming={false} />)
    expect(countOccurrences(html, 'data-slot="trace-collapsible"')).toBe(2)
    expect(countOccurrences(html, 'data-slot="trace-line"')).toBe(2)
    expect(html).toContain(">bash</span>")
    expect(html).toContain(">×7</span>")
    expect(html).toContain(">read_file</span>")
    expect(html).toContain(">×2</span>")
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('data-slot="trace-collapsible-content"')
  })

  it("reveals all N individual tool calls when the collapsed group is expanded", () => {
    const parts = Array.from({ length: 7 }, (_, index) =>
      bashPart(String(index + 1), `echo step-${String(index + 1)}`, "output-available", `out-${String(index + 1)}`),
    )

    const html = renderToStaticMarkup(<ToolGroupRow defaultOpen parts={parts} streaming={false} />)
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('data-slot="trace-collapsible-content"')
    expect(countOccurrences(html, 'data-slot="trace-line"')).toBe(8)
    for (let index = 1; index <= 7; index += 1) {
      expect(html).toContain(`echo step-${String(index)}`)
    }
  })

  it("breaks groups on errored or denied calls and keeps errors prominently highlighted", () => {
    const parts: DynamicToolUIPart[] = [
      bashPart("1", "ls"),
      bashPart("2", "pwd"),
      bashPart("3", "bad-cmd", "output-error", "exit code 127"),
      bashPart("4", "denied-cmd", "output-denied"),
      bashPart("5", "echo after-1"),
      bashPart("6", "echo after-2"),
    ]

    const html = renderToStaticMarkup(<AssistantParts parts={parts} streaming={false} />)
    expect(countOccurrences(html, 'data-slot="trace-collapsible"')).toBe(4)
    expect(countOccurrences(html, ">×2</span>")).toBe(2)
    expect(countOccurrences(html, 'data-status="error"')).toBe(2)
    expect(html).not.toContain(">×4</span>")
    expect(html).not.toContain(">×6</span>")
  })

  it("keeps a currently running tool call visible as an active row with spinner", () => {
    const parts: DynamicToolUIPart[] = [
      bashPart("1", "git status"),
      bashPart("2", "pnpm typecheck"),
      bashPart("3", "pnpm test"),
      bashPart("4", "pnpm build", "input-available"),
    ]

    const html = renderToStaticMarkup(<AssistantParts parts={parts} streaming />)
    expect(countOccurrences(html, 'data-slot="trace-collapsible"')).toBe(2)
    expect(html).toContain(">×3</span>")
    expect(countOccurrences(html, 'data-status="running"')).toBe(1)
  })

  it("preserves single tool calls, reasoning steps, and show_artifact rendering", () => {
    const history: BotUIMessage[] = [
      {
        id: "a-mixed",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "Planning checks", state: "done" },
          bashPart("1", "echo 1"),
          bashPart("2", "echo 2"),
          bashPart("3", "echo 3"),
          {
            type: "dynamic-tool",
            toolCallId: "4",
            toolName: "show_artifact",
            input: { title: "Check Report", kind: "markdown", language: null, content: "All good" },
            state: "output-available",
            output: { type: "text", text: "ok" },
          },
          {
            type: "dynamic-tool",
            toolCallId: "5",
            toolName: "web_search",
            input: { query: "vitest", max_results: 3 },
            state: "output-available",
            output: { type: "text", text: "results" },
          },
          bashPart("6", "echo 4"),
          bashPart("7", "echo 5"),
        ],
      },
    ]

    const first = history[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    const html = renderToStaticMarkup(<AssistantParts parts={first.parts} streaming={false} />)
    expect(html).toContain("Thought")
    expect(html).toContain(">×3</span>")
    expect(html).toContain("Check Report")
    expect(html).toContain("All good")
    expect(html).toContain('Search &quot;vitest&quot;')
    expect(html).toContain(">×2</span>")
    expect(html).not.toContain(">×1</span>")
  })
})
