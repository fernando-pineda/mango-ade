import { describe, expect, it } from "vitest"

import { chunkConverter, historyToUi, storedToUi } from "./chunks"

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
