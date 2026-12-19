import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ botAttachmentRange: vi.fn() }))
vi.mock("@/lib/ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ipc")>()), openUrl: vi.fn() }))

import { ScrollSurface } from "@/components/application/multi-agent-chat/scroll-surface"

import { AssistantParts, PartView, UserParts } from "./chat-parts"
import type { PartDto } from "./ipc"
import { setToolOpen, ToolRow } from "./tool-row"

const owner = { place: "host" as const, bot: 1 }

describe("chat horizontal containment", () => {
  it("scrolls the transcript vertically only", () => {
    const html = renderToStaticMarkup(<ScrollSurface>content</ScrollSurface>)
    expect(html).toContain("overflow-x-hidden")
    expect(html).toContain("overflow-y-auto")
    expect(html).toContain("touch-pan-y")
  })

  it("lets group chat bubbles shrink and wrap long identifiers", () => {
    const text: PartDto = { type: "text", text: "https://example.com/" + "a".repeat(200) }
    const assistant = renderToStaticMarkup(<AssistantParts bubble live={false} messageKey="1-0" owner={owner} parts={[text]} />)
    expect(assistant).toMatch(/data-message="assistant"/)
    expect(assistant).toMatch(/class="[^"]*min-w-0[^"]*overflow-x-hidden[^"]*" data-bubble="assistant"/)
    const user = renderToStaticMarkup(<UserParts bubble owner={owner} parts={[text]} />)
    expect(user).toMatch(/class="[^"]*min-w-0[^"]*" data-bubble="user"/)
    expect(user).toContain("[overflow-wrap:anywhere]")
  })

  it("renders 1:1 messages plain, without bubbles or times, and still wraps long identifiers", () => {
    const text: PartDto = { type: "text", text: "https://example.com/" + "a".repeat(200) }
    const assistant = renderToStaticMarkup(<AssistantParts live={false} messageKey="1-0" owner={owner} parts={[thought, text]} sentAtMs={1_700_000_000_000} />)
    expect(assistant).toMatch(/class="flex max-w-full min-w-0 flex-col gap-3 overflow-x-hidden px-1"/)
    expect(assistant).toContain('data-part="reasoning"')
    expect(assistant).not.toContain("data-bubble")
    expect(assistant).not.toContain("data-bubble-time")
    expect(assistant).not.toContain("rounded-bl-[4px]")
    const user = renderToStaticMarkup(<UserParts owner={owner} parts={[text]} sentAtMs={1_700_000_000_000} />)
    expect(user).toMatch(/class="w-fit max-w-full rounded-2xl bg-background-primary-default px-3 py-\[11px\][^"]*shadow-card[^"]*"/)
    expect(user).not.toContain("data-bubble")
    expect(user).not.toContain("rounded-br-[4px]")
    expect(user).toContain("[overflow-wrap:anywhere]")
  })

  it("shows a reply quote above a plain 1:1 user message and inside a group bubble", () => {
    const parts: PartDto[] = [{ type: "reply", messageId: 4, author: "Ada", excerpt: "the plan", bot: 1 }, said("sounds good")]
    const plain = renderToStaticMarkup(<UserParts owner={owner} parts={parts} />)
    expect(plain).toContain('data-quoted-reply="4"')
    expect(plain.indexOf("data-quoted-reply")).toBeLessThan(plain.indexOf("sounds good"))
    expect(plain).not.toContain("data-bubble")
    expect(plain).toMatch(/class="flex min-w-0 cursor-pointer flex-col[^"]* w-fit max-w-full" data-quoted-reply="4"/)
    expect(plain).toContain("[overflow-wrap:anywhere] max-w-full")
    const bubbled = renderToStaticMarkup(<UserParts bubble owner={owner} parts={parts} sentAtMs={1_700_000_000_000} />)
    expect(bubbled).toMatch(/data-bubble="user"[^>]*><button[^>]*data-quoted-reply="4"/)
    expect(bubbled).toMatch(/class="flex min-w-0 cursor-pointer flex-col[^"]* w-full" data-quoted-reply="4"/)
    expect(bubbled).toContain("[overflow-wrap:anywhere] w-full")
    expect(bubbled).toContain("data-bubble-time")
  })

  it("shows staged images by attachment reference and inline images from their data", () => {
    const stored = renderToStaticMarkup(
      <PartView live={false} owner={owner} part={{ type: "image", mimeType: "image/png", name: "shot.png", data: "", attachmentId: "1-0-shot.png", size: 30 * 1024 * 1024 }} />,
    )
    expect(stored).toContain('data-part="file"')
    expect(stored).toContain("shot.png")
    expect(stored).toContain("30.0 MB")
    expect(stored).not.toContain("data:image/png")
    const inline = renderToStaticMarkup(<PartView live={false} owner={owner} part={{ type: "image", mimeType: "image/png", name: "dot.png", data: "AAA" }} />)
    expect(inline).toContain('src="data:image/png;base64,AAA"')
  })

  it("loads videos over 32 MB only when asked", () => {
    const video = (size: number) =>
      renderToStaticMarkup(<PartView live={false} owner={owner} part={{ type: "video", mimeType: "video/quicktime", name: "Screen Recording.mov", size, attachmentId: "1-0-clip.mov" }} />)
    expect(video(20 * 1024 * 1024)).not.toContain('data-part="video-load"')
    const large = video(200 * 1024 * 1024)
    expect(large).toContain('data-part="video-load"')
    expect(large).toContain("Load video · 200 MB")
  })

  it("keeps a tool row inside the column and wraps its output", () => {
    const part: Extract<PartDto, { type: "tool" }> = {
      type: "tool",
      call: 1,
      action: { name: "web_fetch", url: "https://example.com/" + "b".repeat(200) },
      outcome: { type: "text", text: "c".repeat(300) },
    }
    const html = renderToStaticMarkup(<ToolRow live={false} owner={owner} part={part} />)
    expect(html).toMatch(/class="[^"]*max-w-full[^"]*overflow-hidden[^"]*" data-tool="web_fetch"/)
  })
})

const tool = (call: number, name = "bash"): Extract<PartDto, { type: "tool" }> => ({
  type: "tool",
  call,
  action: { name: "tool_call", tool: name, input: JSON.stringify({ command: `cmd-${String(call)}` }) },
  outcome: { type: "text", text: `out-${String(call)}` },
})
const thought: PartDto = { type: "reasoning", text: "weighing the options" }
const said = (value: string): PartDto => ({ type: "text", text: value })

const assistant = (parts: PartDto[], live = false, messageKey = "9-0") => renderToStaticMarkup(<AssistantParts live={live} messageKey={messageKey} owner={owner} parts={parts} />)

describe("assistant parts grouping", () => {
  const opened: string[] = []
  afterEach(() => {
    for (const key of opened.splice(0)) setToolOpen(key, false)
  })

  it("renders one isolated tool as a plain collapsed row, not a stack", () => {
    const out = assistant([said("before"), tool(1), said("after")])
    expect(out).toContain('data-tool="tool_call"')
    expect(out).not.toContain("data-tool-stack")
  })

  it("renders one isolated thought as a thought block, not a stack", () => {
    const out = assistant([thought, said("after")])
    expect(out).toContain('data-part="reasoning"')
    expect(out).not.toContain("data-tool-stack")
  })

  it("renders two or more consecutive tools and thoughts as one stack", () => {
    const out = assistant([thought, tool(1), tool(2)])
    expect(out.match(/data-tool-stack=/g)).toHaveLength(1)
    expect(out).toContain("Thought · 2 tools")
    expect(out).not.toContain("data-tool=")
    expect(out).not.toContain('data-part="reasoning"')
  })

  it("keeps the order of stacks, text and media around them", () => {
    const out = assistant([tool(1), tool(2), said("middle text"), tool(3), tool(4), tool(5), { type: "image", mimeType: "image/png", data: "AA==" }, tool(6)])
    const first = out.indexOf("Ran 2 tools")
    const text = out.indexOf("middle text")
    const second = out.indexOf("Ran 3 tools")
    const image = out.indexOf('data-part="image"')
    const last = out.indexOf('data-tool="tool_call"')
    expect(first).toBeGreaterThan(-1)
    expect(first).toBeLessThan(text)
    expect(text).toBeLessThan(second)
    expect(second).toBeLessThan(image)
    expect(image).toBeLessThan(last)
    expect(out.match(/data-tool-stack=/g)).toHaveLength(2)
  })

  it("keys a stack's open state by its first tool call so it survives a remount and the live reply landing in history", () => {
    const parts = [thought, tool(1), tool(2)]
    expect(assistant(parts, true, "live")).toContain('aria-expanded="false"')
    opened.push("host:1:stack:1")
    setToolOpen("host:1:stack:1", true)
    expect(assistant(parts, true, "live")).toContain("data-tool-stack-list")
    expect(assistant(parts, false, "9-0")).toContain("data-tool-stack-list")
    expect(assistant([tool(3), tool(4)], false, "9-0")).not.toContain("data-tool-stack-list")
  })

  it("keys a stack with no tool call by message and position", () => {
    const parts = [thought, thought]
    expect(assistant(parts, false, "9-0")).toContain('aria-expanded="false"')
    opened.push("host:1:9-0:0")
    setToolOpen("host:1:9-0:0", true)
    expect(assistant(parts, false, "9-0")).toContain("data-tool-stack-list")
    expect(assistant(parts, false, "10-1")).not.toContain("data-tool-stack-list")
  })

  it("marks only a stack that ends the live reply as live", () => {
    const parts = [tool(1), { ...tool(2), outcome: null }]
    expect(assistant(parts, true)).toContain("Running bash · 1/2")
    expect(assistant(parts, false)).toContain("Ran 2 tools")
    expect(assistant([...parts, said("tail")], true)).toContain("Ran 2 tools")
  })
})

describe("streamed text entrance", () => {
  it("animates a live reply in from a blur and shows a historical one crisp on the first frame", () => {
    const live = renderToStaticMarkup(<PartView live owner={owner} part={said("hello there")} />)
    const history = renderToStaticMarkup(<PartView live={false} owner={owner} part={said("hello there")} />)
    expect(live).toContain("blur(5px)")
    expect(live).toContain("opacity:0")
    expect(history).toContain("hello there")
    expect(history).not.toContain("blur(5px)")
    expect(history).toContain("opacity:1")
  })
})
