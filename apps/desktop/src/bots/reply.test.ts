import { describe, expect, it } from "vitest"

import { userMessage } from "./chat-store"
import { replyTargetOf } from "./reply"

const message = (parts: Parameters<typeof replyTargetOf>[0]["parts"], id?: number) => ({ ...(id === undefined ? {} : { id }), role: "assistant" as const, parts, sentAtMs: 1 })

describe("reply targets", () => {
  it("quotes a persisted message by its text with mentions shown as names", () => {
    const target = replyTargetOf(message([{ type: "text", text: "ask [@Bob](agent:mac:2)\n  to  look" }], 5), "Ada", 1)
    expect(target).toEqual({ messageId: 5, author: "Ada", bot: 1, excerpt: "ask @Bob to look" })
  })

  it("cuts a long quote to 160 characters", () => {
    const target = replyTargetOf(message([{ type: "text", text: "x".repeat(400) }], 5), "You")
    expect(target?.excerpt).toBe(`${"x".repeat(160)}...`)
    expect(target).not.toHaveProperty("bot")
  })

  it("falls back to the attachment name and refuses messages that are not stored or have nothing to quote", () => {
    expect(replyTargetOf(message([{ type: "file", mimeType: "text/plain", name: "plan.txt", size: 3, attachmentId: "a" }], 6), "You")?.excerpt).toBe("plan.txt")
    expect(replyTargetOf(message([{ type: "text", text: "hi" }]), "You")).toBeNull()
    expect(replyTargetOf(message([{ type: "tool", call: 1, action: { name: "agents" }, outcome: null }], 7), "Ada")).toBeNull()
  })

  it("shows the quote on the optimistic message before the daemon stores it", () => {
    const sent = userMessage({ text: "why", images: [], videos: [], files: [], reply: { messageId: 5, author: "Ada", excerpt: "the plan" } }, 10)
    expect(sent.parts).toEqual([{ type: "reply", messageId: 5, author: "Ada", excerpt: "the plan" }, { type: "text", text: "why" }])
  })
})
