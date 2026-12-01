import { describe, expect, it } from "vitest"

import { appendReport, chunkConverter, historyToUi, storedToUi } from "./chunks"
import { dispatchBotReport, subscribeBotReport } from "./store"

describe("chunkConverter", () => {
  it("opens a new part when the reply switches between reasoning, text and tools", () => {
    const convert = chunkConverter()
    const chunks = [
      ...convert({ type: "reasoning", delta: "hm" }),
      ...convert({ type: "text", delta: "Hel" }),
      ...convert({ type: "text", delta: "lo" }),
      ...convert({ type: "tool-started", call: 1, action: { name: "browser_open", url: "https://example.com" } }),
      ...convert({ type: "tool-ended", call: 1, outcome: { type: "failed", reason: "no display" } }),
      ...convert({ type: "text", delta: "sorry" }),
      ...convert({ type: "finished" }),
    ]
    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "start",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "tool-input-available",
      "tool-output-error",
      "text-start",
      "text-delta",
      "text-end",
      "finish",
    ])
    expect(chunks[8]).toMatchObject({ toolCallId: "1", toolName: "browser_open", input: { url: "https://example.com" } })
  })

  it("reports a failed reply as an error chunk", () => {
    const convert = chunkConverter()
    expect(convert({ type: "failed", message: "the agent exited" })).toEqual([
      { type: "start" },
      { type: "error", errorText: "the agent exited" },
    ])
  })
})

describe("storedToUi", () => {
  it("marks a tool call without an outcome as interrupted", () => {
    const [message] = storedToUi([
      { role: "assistant", sentAtMs: 1, parts: [{ type: "tool", call: 3, action: { name: "screenshot" }, outcome: null }] },
    ])
    expect(message?.parts[0]).toMatchObject({ type: "dynamic-tool", toolName: "screenshot", state: "output-error" })
  })
})

describe("historyToUi", () => {
  it("shows a tool call of a running reply as still running", () => {
    const { replying } = historyToUi({ messages: [], replying: [{ type: "tool", call: 1, action: { name: "agents" }, outcome: null }] })
    expect(replying?.parts[0]).toMatchObject({ type: "dynamic-tool", toolName: "agents", state: "input-available" })
  })

  it("maps web_search, web_fetch, and external tool_call chunks", () => {
    const convert = chunkConverter()
    const chunks = [
      ...convert({ type: "tool-started", call: 1, action: { name: "web_search", query: "rust", max_results: 5 } }),
      ...convert({ type: "tool-ended", call: 1, outcome: { type: "text", text: "1. Rust" } }),
      ...convert({ type: "tool-started", call: 2, action: { name: "tool_call", tool: "custom_fetch", input: "{}" } }),
      ...convert({ type: "tool-ended", call: 2, outcome: { type: "text", text: "ok" } }),
      ...convert({ type: "finished" }),
    ]
    expect(chunks).toContainEqual({
      type: "tool-input-available",
      toolCallId: "1",
      toolName: "web_search",
      input: { query: "rust", max_results: 5 },
      dynamic: true,
    })
    expect(chunks).toContainEqual({
      type: "tool-input-available",
      toolCallId: "2",
      toolName: "tool_call",
      input: { tool: "custom_fetch", input: "{}" },
      dynamic: true,
    })
  })
})

describe("chat events", () => {
  it("converts agent reports and compaction events with metadata and deduplicates live appends", () => {
    const report = {
      role: "system" as const,
      sentAtMs: 1_700_000_000_000,
      kind: "agent-report" as const,
      agent: { session: 7, name: "builder", program: "shell" },
      parts: [{ type: "text" as const, text: "Build failed on migration test" }],
    }
    const initial = storedToUi([report])
    expect(initial[0]?.role).toBe("system")
    expect(initial[0]?.metadata).toEqual({
      sentAtMs: 1_700_000_000_000,
      kind: "agent-report",
      agent: { session: 7, name: "builder", program: "shell" },
    })

    const deduped = appendReport(initial, report)
    expect(deduped).toHaveLength(1)

    const compaction = {
      role: "system" as const,
      sentAtMs: 1_700_000_005_000,
      kind: "compaction" as const,
      parts: [{ type: "text" as const, text: "Compacted 6 messages after inactivity" }],
    }
    const appended = appendReport(initial, compaction)
    expect(appended).toHaveLength(2)
    expect(appended[1]?.metadata).toEqual({ sentAtMs: 1_700_000_005_000, kind: "compaction" })
    expect(appendReport(appended, compaction)).toHaveLength(2)
  })

  it("delivers dispatched events only to matching place and bot subscribers", () => {
    const seen: string[] = []
    const unsub = subscribeBotReport("local", 3, (message) => {
      const part = message.parts[0]
      if (part?.type === "text") seen.push(part.text)
    })
    dispatchBotReport({
      place: "host",
      bot: 3,
      message: {
        role: "system",
        sentAtMs: 1,
        kind: "agent-report",
        agent: { session: 2, name: "w", program: null },
        parts: [{ type: "text", text: "wrong place" }],
      },
    })
    dispatchBotReport({
      place: "local",
      bot: 4,
      message: {
        role: "system",
        sentAtMs: 2,
        kind: "agent-report",
        agent: { session: 2, name: "w", program: null },
        parts: [{ type: "text", text: "wrong bot" }],
      },
    })
    dispatchBotReport({
      place: "local",
      bot: 3,
      message: {
        role: "system",
        sentAtMs: 3,
        kind: "agent-report",
        agent: { session: 2, name: "w", program: "shell" },
        parts: [{ type: "text", text: "PR #42 opened" }],
      },
    })
    unsub()
    expect(seen).toEqual(["PR #42 opened"])
  })

  it("maps stored image parts to FileUIPart data URLs", () => {
    const [message] = storedToUi([
      {
        role: "user",
        sentAtMs: 1_700_000_000_000,
        parts: [
          { type: "image", mimeType: "image/png", name: "screen.png", data: "AQID" },
          { type: "text", text: "What is this?" },
        ],
      },
    ])
    expect(message?.parts).toEqual([
      { type: "file", mediaType: "image/png", filename: "screen.png", url: "data:image/png;base64,AQID" },
      { type: "text", text: "What is this?", state: "done" },
    ])
  })

  it("maps stored video parts to attachment URLs and data URLs and parses attachment refs", async () => {
    const { parseBotAttachmentUrl } = await import("./chunks")
    const [fromHistory, fromQueue] = storedToUi([
      {
        role: "user",
        sentAtMs: 1_700_000_000_100,
        parts: [
          {
            type: "video",
            mimeType: "video/mp4",
            name: "demo.mp4",
            size: 4096,
            attachmentId: "1700-0-demo.mp4",
            place: "host",
            bot: 9,
          },
          { type: "text", text: "Check playback" },
        ],
      },
      {
        role: "user",
        sentAtMs: 1_700_000_000_200,
        parts: [
          {
            type: "video",
            mimeType: "video/webm",
            name: "queued.webm",
            size: 3,
            data: "AQID",
          },
        ],
      },
    ])

    const videoPart = fromHistory?.parts[0]
    expect(videoPart).toEqual({
      type: "file",
      mediaType: "video/mp4",
      filename: "demo.mp4",
      url: "mango-bot-attachment://host/9/1700-0-demo.mp4?size=4096",
    })
    if (videoPart?.type === "file") {
      expect(parseBotAttachmentUrl(videoPart.url)).toEqual({
        place: "host",
        bot: 9,
        attachmentId: "1700-0-demo.mp4",
        size: 4096,
      })
    }
    expect(fromQueue?.parts).toEqual([
      {
        type: "file",
        mediaType: "video/webm",
        filename: "queued.webm",
        url: "data:video/webm;base64,AQID",
      },
    ])
  })

  it("maps stored create_agent tool calls for trace rendering", () => {
    const [message] = storedToUi([
      {
        role: "assistant",
        sentAtMs: 1_700_000_000_001,
        parts: [
          {
            type: "tool",
            call: 9,
            action: {
              name: "create_agent",
              agent_name: "builder",
              program: "demo-agent",
              args: ["--fast"],
              cwd: "/tmp/repo",
              parent: null,
              prompt: "Run tests",
            },
            outcome: { type: "text", text: "created agent 12" },
          },
        ],
      },
    ])
    expect(message?.parts).toEqual([
      {
        type: "dynamic-tool",
        toolName: "create_agent",
        toolCallId: "9",
        input: {
          agent_name: "builder",
          program: "demo-agent",
          args: ["--fast"],
          cwd: "/tmp/repo",
          parent: null,
          prompt: "Run tests",
        },
        state: "output-available",
        output: { type: "text", text: "created agent 12" },
      },
    ])
  })
})
