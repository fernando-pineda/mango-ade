import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ botAttachment: vi.fn() }))
vi.mock("@/lib/ipc", () => ({ openUrl: vi.fn() }))

import { ScrollSurface } from "@/components/application/multi-agent-chat/scroll-surface"

import { AssistantParts, UserParts } from "./chat-parts"
import type { PartDto } from "./ipc"
import { ToolRow } from "./tool-row"

const owner = { place: "host" as const, bot: 1 }

describe("chat horizontal containment", () => {
  it("scrolls the transcript vertically only", () => {
    const html = renderToStaticMarkup(<ScrollSurface>content</ScrollSurface>)
    expect(html).toContain("overflow-x-hidden")
    expect(html).toContain("overflow-y-auto")
    expect(html).toContain("touch-pan-y")
  })

  it("lets assistant and user bubbles shrink and wrap long identifiers", () => {
    const text: PartDto = { type: "text", text: "https://example.com/" + "a".repeat(200) }
    const assistant = renderToStaticMarkup(<AssistantParts live={false} owner={owner} parts={[text]} />)
    expect(assistant).toMatch(/data-message="assistant"/)
    expect(assistant).toMatch(/class="[^"]*min-w-0[^"]*overflow-x-hidden[^"]*" data-message="assistant"/)
    const user = renderToStaticMarkup(<UserParts owner={owner} parts={[text]} />)
    expect(user).toMatch(/class="[^"]*min-w-0[^"]*" data-message="user"/)
    expect(user).toContain("[overflow-wrap:anywhere]")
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
