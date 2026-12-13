import { describe, expect, it } from "vitest"

import { appendMessage, applyChunk, compactionSummary, editedMessage, isLastChunk, outgoingFrom, previewLine, rewindMessages, sinceLatestBoundary, withBoundary } from "./chat-model"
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

  it("keeps generative UI in order with the text around it", () => {
    const parts = run([
      { type: "text", delta: "Before" },
      { type: "ui", component: { kind: "callout", tone: "info", title: "Note", body: "Body" } },
      { type: "text", delta: "After" },
      { type: "finished" },
    ])
    expect(parts.map((part) => part.type)).toEqual(["text", "ui", "text"])
  })
})

describe("isLastChunk", () => {
  it("ends the live reply on a finish, a failure and a dropped connection but not on content", () => {
    expect(isLastChunk({ type: "finished" })).toBe(true)
    expect(isLastChunk({ type: "failed", message: "x" })).toBe(true)
    expect(isLastChunk({ type: "disconnected" })).toBe(true)
    expect(isLastChunk({ type: "text", delta: "x" })).toBe(false)
    expect(run([{ type: "text", delta: "Half" }, { type: "disconnected" }])).toEqual([{ type: "text", text: "Half" }])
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

  it("splits the headline of a fresh session and a compacted conversation", () => {
    expect(compactionSummary("Fresh session: Owner: one; Bot: two")).toEqual({ headline: "Fresh session", summary: "Owner: one; Bot: two" })
    expect(compactionSummary("Conversation compacted: Owner: one")).toEqual({ headline: "Conversation compacted", summary: "Owner: one" })
    expect(compactionSummary("Fresh session")).toEqual({ headline: "Fresh session", summary: "" })
  })

  const text = (sentAtMs: number): MessageDto => ({ role: "user", parts: [{ type: "text", text: String(sentAtMs) }], sentAtMs })
  const notice = (sentAtMs: number, kind: "compaction" | "clear" = "compaction"): MessageDto => ({
    role: "system",
    parts: [{ type: "text", text: kind === "clear" ? "Session cleared" : "Fresh session: x" }],
    sentAtMs,
    kind,
  })
  const run = (from: number, to: number): MessageDto[] => Array.from({ length: to - from + 1 }, (_, index) => text(from + index))

  it("keeps the last ten messages before the latest compaction and everything after it", () => {
    expect(sinceLatestBoundary([])).toEqual([])
    expect(sinceLatestBoundary([text(1), text(2)])).toEqual([text(1), text(2)])
    expect(sinceLatestBoundary([text(1), notice(2), text(3)])).toEqual([text(1), notice(2), text(3)])
    expect(sinceLatestBoundary([...run(1, 12), notice(20), text(21)])).toEqual([...run(3, 12), notice(20), text(21)])
    expect(sinceLatestBoundary([...run(1, 3), notice(4), ...run(5, 14), notice(20), text(21)])).toEqual([...run(5, 14), notice(20), text(21)])
  })

  it("starts at a clear and never reaches past it when a compaction follows", () => {
    expect(sinceLatestBoundary([...run(1, 5), notice(6, "clear"), text(7)])).toEqual([notice(6, "clear"), text(7)])
    expect(sinceLatestBoundary([...run(1, 5), notice(6, "clear"), text(7), text(8), notice(9), text(10)])).toEqual([text(7), text(8), notice(9), text(10)])
    expect(sinceLatestBoundary([notice(1), text(2), notice(3, "clear")])).toEqual([notice(3, "clear")])
  })

  it("keeps ten messages and a pending one at a compaction notice, ignoring a notice it already shows", () => {
    const pending: MessageDto = { role: "user", parts: [{ type: "text", text: "new" }], sentAtMs: 99 }
    expect(withBoundary([...run(1, 12), pending], notice(50), pending)).toEqual([...run(3, 12), notice(50), pending])
    expect(withBoundary(run(1, 3), notice(50))).toEqual([...run(1, 3), notice(50)])
    expect(withBoundary([...run(1, 2), notice(3, "clear"), ...run(4, 6), pending], notice(50), pending)).toEqual([...run(4, 6), notice(50), pending])
    const shown = [...run(1, 2), notice(50), pending]
    expect(withBoundary(shown, { ...notice(50) }, pending)).toEqual(shown)
  })

  it("wipes every earlier message at a clear notice and keeps only a pending one", () => {
    const pending: MessageDto = { role: "user", parts: [{ type: "text", text: "new" }], sentAtMs: 99 }
    expect(withBoundary([...run(1, 12), notice(20), pending], notice(50, "clear"), pending)).toEqual([notice(50, "clear"), pending])
    expect(withBoundary(run(1, 3), notice(50, "clear"), pending)).toEqual([notice(50, "clear")])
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

  it("keeps svg and unsupported image or video types out of the vision and video channels", () => {
    const part = (mediaType: string, filename: string) => ({ type: "file" as const, mediaType, filename, url: `data:${mediaType};base64,AAA` })
    const outgoing = outgoingFrom("hi", [
      part("image/png", "a.png"),
      part("image/jpeg", "b.jpg"),
      part("image/webp", "c.webp"),
      part("image/gif", "d.gif"),
      part("IMAGE/PNG ", "e.png"),
      part("video/mp4", "f.mp4"),
      part("video/webm", "g.webm"),
      part("image/svg+xml", "h.svg"),
      part("image/heic", "i.heic"),
      part("image/tiff", "j.tiff"),
      part("image/avif", "k.avif"),
      part("video/x-msvideo", "l.avi"),
    ])
    expect(outgoing.images.map((input) => input.name)).toEqual(["a.png", "b.jpg", "c.webp", "d.gif", "e.png"])
    expect(outgoing.videos.map((input) => input.name)).toEqual(["f.mp4", "g.webm"])
    expect(outgoing.files.map((input) => input.name)).toEqual(["h.svg", "i.heic", "j.tiff", "k.avif", "l.avi"])
  })

  it("rewinds to the messages stored before an id and keeps only the optimistic one it is told to", () => {
    const stored = (id: number): MessageDto => ({ id, role: "user", parts: [], sentAtMs: id })
    const optimistic: MessageDto = { role: "user", parts: [], sentAtMs: 99 }
    const messages = [stored(3), stored(5), stored(8), optimistic, { role: "user" as const, parts: [], sentAtMs: 100 }]
    expect(rewindMessages(messages, 8).map((message) => message.sentAtMs)).toEqual([3, 5])
    expect(rewindMessages(messages, 8, optimistic).map((message) => message.sentAtMs)).toEqual([3, 5, 99])
    expect(rewindMessages(messages, 4).map((message) => message.sentAtMs)).toEqual([3])
  })

  it("rebuilds an edited message from the new text and the original attachments", () => {
    const original: MessageDto = {
      id: 4,
      role: "user",
      parts: [
        { type: "file", mimeType: "text/plain", name: "notes.txt", size: 5, attachmentId: "1-notes.txt" },
        { type: "text", text: "old" },
      ],
      sentAtMs: 1,
    }
    expect(editedMessage(original, "new", 7)).toEqual({
      role: "user",
      parts: [original.parts[0], { type: "text", text: "new" }],
      sentAtMs: 7,
    })
    expect(editedMessage(original, "", 7).parts).toEqual([original.parts[0]])
  })
})
