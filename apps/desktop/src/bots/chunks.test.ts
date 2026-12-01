import { describe, expect, it } from "vitest"

import { appendReport, chunkConverter, historyToUi, storedToUi } from "./chunks"
import { dispatchBotReport, subscribeBotReport } from "./store"
import { formatDelegationMessage } from "./delegate-agent-dialog"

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
})

describe("agent reports", () => {
  it("converts system agent reports with metadata and deduplicates live appends", () => {
    const report = {
      role: "system" as const,
      sentAtMs: 1_700_000_000_000,
      agent: { session: 7, name: "builder" },
      parts: [{ type: "text" as const, text: "Build failed on migration test" }],
    }
    const initial = storedToUi([report])
    expect(initial[0]?.role).toBe("system")
    expect(initial[0]?.metadata).toEqual({ sentAtMs: 1_700_000_000_000, agent: { session: 7, name: "builder" } })

    const deduped = appendReport(initial, report)
    expect(deduped).toHaveLength(1)

    const nextReport = {
      ...report,
      sentAtMs: 1_700_000_005_000,
      parts: [{ type: "text" as const, text: "PR #99 opened" }],
    }
    const appended = appendReport(initial, nextReport)
    expect(appended).toHaveLength(2)
    expect(appended[1]?.metadata?.agent).toEqual({ session: 7, name: "builder" })
  })

  it("delivers dispatched reports only to matching place and bot subscribers", () => {
    const seen: string[] = []
    const unsub = subscribeBotReport("local", 3, (message) => {
      const part = message.parts[0]
      if (part?.type === "text") seen.push(part.text)
    })
    dispatchBotReport({
      place: "host",
      bot: 3,
      message: { role: "system", sentAtMs: 1, agent: { session: 2, name: "w" }, parts: [{ type: "text", text: "wrong place" }] },
    })
    dispatchBotReport({
      place: "local",
      bot: 4,
      message: { role: "system", sentAtMs: 2, agent: { session: 2, name: "w" }, parts: [{ type: "text", text: "wrong bot" }] },
    })
    dispatchBotReport({
      place: "local",
      bot: 3,
      message: { role: "system", sentAtMs: 3, agent: { session: 2, name: "w" }, parts: [{ type: "text", text: "PR #42 opened" }] },
    })
    unsub()
    expect(seen).toEqual(["PR #42 opened"])
  })

  it("formats non-blocking delegation requests for a concrete agent", () => {
    expect(formatDelegationMessage({ id: 9, name: "qa-worker" }, "  Run e2e suite  ")).toBe(
      'Delegate to agent "qa-worker" (session #9) using prompt_agent without blocking: Run e2e suite',
    )
  })
})
