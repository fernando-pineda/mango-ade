import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ botAttachmentRange: vi.fn() }))
vi.mock("@/lib/ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ipc")>()), openUrl: vi.fn() }))

import { peerAgentsStore } from "./agent-mention-input"
import type { MessageDto } from "./ipc"
import { UserMessage } from "./user-message"

const owner = { place: "host" as const, bot: 1 }
const text = (value: string, id = 5): MessageDto => ({ id, role: "user", parts: [{ type: "text", text: value }], sentAtMs: 1 })

function button(html: string, label: string): string {
  return new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html)?.[0] ?? ""
}

function render(message: MessageDto, overrides: Partial<Parameters<typeof UserMessage>[0]> = {}): string {
  return renderToStaticMarkup(
    <UserMessage editable editing={false} hasLater={false} message={message} offline={false} owner={owner} onCancel={() => {}} onEdit={() => {}} onSave={() => {}} {...overrides} />,
  )
}

describe("user message actions", () => {
  it("shows copy and edit side by side, always mounted, hover revealed and always visible on touch", () => {
    const html = render(text("hello"))
    expect(html.indexOf('aria-label="Copy message"')).toBeGreaterThan(-1)
    expect(html.indexOf('aria-label="Copy message"')).toBeLessThan(html.indexOf('aria-label="Edit message"'))
    expect(html).toContain("group-hover/message:opacity-100")
    expect(html).toContain("focus-within:opacity-100")
    expect(html).toContain("[@media(hover:none)]:opacity-100")
    expect(html).toContain('class="group/message')
    expect(button(html, "Edit message")).not.toContain('disabled=""')
  })

  it("hides copy for an attachment-only message but keeps edit usable", () => {
    const html = render({ id: 5, role: "user", parts: [{ type: "file", mimeType: "text/plain", size: 1, attachmentId: "a.txt" }], sentAtMs: 1 })
    expect(html).not.toContain("Copy message")
    expect(html).toContain('aria-label="Edit message"')
  })

  it("disables edit for a message at or before the latest compaction, update or clear but keeps copy", () => {
    const html = render(text("old"), { editable: false })
    expect(button(html, "Edit message")).toContain('disabled=""')
    expect(button(html, "Copy message")).not.toContain('disabled=""')
  })

  it("disables edit while the message is still optimistic or the device is offline", () => {
    const optimistic = render({ role: "user", parts: [{ type: "text", text: "hi" }], sentAtMs: 1 })
    expect(button(optimistic, "Edit message")).toContain('disabled=""')
    const offline = render(text("hi"), { offline: true })
    expect(button(offline, "Edit message")).toContain('disabled=""')
    expect(button(offline, "Copy message")).not.toContain('disabled=""')
  })
})

describe("user message editor", () => {
  it("edits in the mention field and warns that saving rewinds the chat only when later messages exist", () => {
    const withLater = render(text("fix me"), { editing: true, hasLater: true })
    expect(withLater).toContain("data-message-editor")
    expect(withLater).toMatch(/role="textbox"[^>]*aria-label="Edit message"[^>]*contentEditable="true"/)
    expect(withLater).toContain("Saving rewinds the chat to this message")
    expect(withLater).toContain("Cancel")
    expect(withLater).toContain("Save")
    expect(withLater).not.toContain("Copy message")
    expect(render(text("fix me"), { editing: true })).not.toContain("rewinds the chat")
  })

  it("keeps the attachments visible and lets an attachment-only message be saved without text", () => {
    const html = render(
      { id: 5, role: "user", parts: [{ type: "file", mimeType: "text/plain", name: "notes.txt", size: 5, attachmentId: "a.txt" }], sentAtMs: 1 },
      { editing: true },
    )
    expect(html).toContain("notes.txt")
    expect(/<button[^>]*data-message-save[^>]*>/.exec(html)?.[0]).not.toContain('disabled=""')
  })
})

describe("agent mentions in sent messages", () => {
  it("renders a mention as an inline avatar chip with the agent name instead of the raw token", () => {
    peerAgentsStore.set(new Map([["host", [{ place: "mac", bot: 3, name: "Mac", replying: false, local: false, avatar: { shape: "star", color: "#22c55e" } }]]]))
    const html = render(text("mándale mensaje a [@Mac](agent:mac:3) para x cosa"))
    expect(html).toMatch(/mándale mensaje a <span[^>]*data-agent-mention="mac:3"[^>]*>.*Mac<\/span><\/span> para x cosa/)
    expect(html).not.toContain("[@Mac]")
    expect(html).not.toContain("agent:mac:3")
    peerAgentsStore.set(new Map())
  })

  it("keeps a chip for an agent that is no longer listed and leaves plain text exactly as sent", () => {
    const gone = render(text("ping [@Old](agent:vps:9)"))
    expect(gone).toContain('data-agent-mention="vps:9"')
    expect(gone).toContain("Old")
    const plain = render(text("see [@docs](https://example.com) and [link](agent:x:1)"))
    expect(plain).toContain("see [@docs](https://example.com) and [link](agent:x:1)")
    expect(plain).not.toContain("data-agent-mention")
  })
})
