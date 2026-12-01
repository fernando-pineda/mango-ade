import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { BotStatusAvatar, avatarToIndicatorState } from "./bot-avatar"
import { BotView } from "./bot-view"
import { BotChat } from "./chat"
import { historyToUi, type BotUIMessage } from "./chunks"
import { BOT_DRAFTS_STORAGE_KEY, clearBotDraft, getBotDraft, setBotDraft } from "./drafts"
import type { Bot, Effort } from "./ipc"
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
