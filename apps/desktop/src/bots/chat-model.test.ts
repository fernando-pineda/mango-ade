import { describe, expect, it } from "vitest"

import { appendMessage, applyChunk, compactionSummary, outgoingFrom, previewLine } from "./chat-model"
import type { ChunkDto, MessageDto, PartDto } from "./ipc"

function run(chunks: readonly ChunkDto[]): PartDto[] {
  return chunks.reduce<PartDto[]>((parts, chunk) => applyChunk(parts, chunk), [])
}

describe("applyChunk", () => {
  it("merges deltas of the same kind and starts a new part when the kind changes", () => {
    expect(
      run([
        { type: "reasoning", delta: "Look " },
        { type: "reasoning", delta: "first" },
        { type: "text", delta: "Hello " },
        { type: "text", delta: "there" },
      ]),
    ).toEqual([
      { type: "reasoning", text: "Look first" },
      { type: "text", text: "Hello there" },
    ])
  })

  it("keeps every tool call as its own part and fills its outcome by call id", () => {
    const parts = run([
      { type: "tool-started", call: 1, action: { name: "agents" } },
      { type: "tool-started", call: 2, action: { name: "agents" } },
      { type: "tool-ended", call: 2, outcome: { type: "text", text: "two" } },
      { type: "tool-ended", call: 1, outcome: { type: "failed", reason: "nope" } },
    ])
    expect(parts).toEqual([
      { type: "tool", call: 1, action: { name: "agents" }, outcome: { type: "failed", reason: "nope" } },
      { type: "tool", call: 2, action: { name: "agents" }, outcome: { type: "text", text: "two" } },
    ])
  })

  it("keeps composable UI in order with the text around it", () => {
    const parts = run([
      { type: "text", delta: "Before" },
      { type: "ui", component: { kind: "callout", tone: "info", title: "Note", body: "Body" } },
      { type: "text", delta: "After" },
      { type: "finished" },
    ])
    expect(parts.map((part) => part.type)).toEqual(["text", "ui", "text"])
  })
})

describe("chat helpers", () => {
  it("drops a duplicate report and keeps distinct ones", () => {
    const report: MessageDto = { role: "system", parts: [{ type: "text", text: "done" }], sentAtMs: 5, kind: "agent-report" }
    const once = appendMessage([], report)
    expect(appendMessage(once, { ...report })).toHaveLength(1)
    expect(appendMessage(once, { ...report, sentAtMs: 6 })).toHaveLength(2)
  })

  it("splits the compaction headline from its summary", () => {
    expect(compactionSummary("Compacted 12 messages after inactivity. Summary here")).toEqual({
      headline: "Compacted 12 messages after inactivity",
      summary: "Summary here",
    })
    expect(compactionSummary("Something else")).toEqual({ headline: "Conversation compacted", summary: "Something else" })
    expect(compactionSummary("Fresh session after the Mango 2.2.0 update: Owner: ship it")).toEqual({
      headline: "Fresh session after the Mango 2.2.0 update",
      summary: "Owner: ship it",
    })
  })

  it("flattens whitespace for one-line previews", () => {
    expect(previewLine("  one\n\ntwo   three ")).toBe("one two three")
  })

  it("routes attachments to images, videos and files by mime type", () => {
    const outgoing = outgoingFrom("hi", [
      { type: "file", mediaType: "image/png", filename: "a.png", url: "data:image/png;base64,AAA" },
      { type: "file", mediaType: "video/mp4", url: "data:video/mp4;base64,BBB" },
      { type: "file", mediaType: "application/pdf", filename: "c.pdf", url: "data:application/pdf;base64,CCC" },
    ])
    expect(outgoing).toEqual({
      text: "hi",
      images: [{ mimeType: "image/png", name: "a.png", dataBase64: "AAA" }],
      videos: [{ mimeType: "video/mp4", dataBase64: "BBB" }],
      files: [{ mimeType: "application/pdf", name: "c.pdf", dataBase64: "CCC" }],
    })
  })
})
