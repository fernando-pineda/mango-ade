import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"

import type { OutcomeDto, PartDto } from "./ipc"
import { setToolOpen } from "./tool-row"
import type { StackPart } from "./tool-parts"
import { ToolStack } from "./tool-stack"

const owner = { place: "host" as const, bot: 1 }
const STACK_KEY = "host:1:7-0:0"
const opened: string[] = []

const open = (key: string) => {
  opened.push(key)
  setToolOpen(key, true)
}

const tool = (call: number, outcome: OutcomeDto | null = { type: "text", text: `out-${String(call)}` }): Extract<PartDto, { type: "tool" }> => ({
  type: "tool",
  call,
  action: { name: "tool_call", tool: "bash", input: JSON.stringify({ command: `cmd-${String(call)}` }) },
  outcome,
})
const thought = (text = "weighing the options"): Extract<PartDto, { type: "reasoning" }> => ({ type: "reasoning", text })

const html = (parts: StackPart[], live = false) => renderToStaticMarkup(<ToolStack live={live} owner={owner} parts={parts} stackKey={STACK_KEY} />)

afterEach(() => {
  for (const key of opened.splice(0)) setToolOpen(key, false)
})

describe("ToolStack", () => {
  it("starts collapsed as one compact trigger with the chevron beside the text", () => {
    const out = html([tool(1), tool(2), tool(3)])
    expect(out).toContain("Ran 3 tools")
    expect(out).toContain('aria-expanded="false"')
    expect(out).toContain("w-fit max-w-full")
    expect(out).toContain("focus-visible:ring-2 focus-visible:ring-border-focus-ring")
    expect(out).toContain("hover:bg-background-secondary-default")
    expect(out).not.toContain("data-tool-stack-list")
    expect(out).not.toContain("data-tool=")
    expect(out).not.toContain("data-tool-stack-failed")
    expect(out).toContain('data-tool-stack-state="done"')
  })

  it("summarises thoughts and tools together", () => {
    expect(html([thought(), tool(1)])).toContain("Thought · 1 tool")
    expect(html([thought(), tool(1), tool(2)])).toContain("Thought · 2 tools")
  })

  it("shimmers the active title with progress while a tool runs", () => {
    const out = html([tool(1), tool(2, null)], true)
    expect(out).toContain('data-tool-stack-state="running"')
    expect(out).toContain('aria-label="Running bash · 1/2"')
    expect(out).toContain("agent-progress-loading-text")
    expect(html([tool(1), thought()], true)).toContain('aria-label="Thinking · 1/1"')
  })

  it("does not shimmer once the work is over", () => {
    expect(html([tool(1), tool(2)], true)).not.toContain("agent-progress-loading-text")
  })

  it("shows how many tools failed in a destructive pill", () => {
    const failed: OutcomeDto = { type: "failed", reason: "boom" }
    const one = html([tool(1), tool(2, failed)])
    expect(one).toContain("1 failed")
    expect(one).toContain("data-tool-stack-failed")
    expect(one).toContain("bg-background-tertiary-error")
    expect(one).toContain("text-text-destructive")
    expect(one).toContain('data-tool-stack-state="failed"')
    expect(html([tool(1, failed), tool(2, failed), tool(3)])).toContain("2 failed")
  })

  it("lists every row on a cardless vertical rail once opened, each row still collapsed", () => {
    open(STACK_KEY)
    const out = html([thought(), tool(1), tool(2)])
    const list = out.slice(out.indexOf("<ul"), out.indexOf("</ul>"))
    expect(out).toContain('aria-expanded="true"')
    expect(list).toContain("data-tool-stack-list")
    expect(list).toContain("border-s border-separator-border")
    for (const chrome of ["max-h-80", "overflow-y-auto", "divide-y", "rounded-xl", "bg-background-primary-default"]) expect(list).not.toContain(chrome)
    expect(out.match(/data-tool="tool_call"/g)).toHaveLength(2)
    expect(out).toContain('data-part="reasoning"')
    expect(out).not.toContain("data-tool-details")
    expect(out).toContain("cmd-1")
    expect(out).not.toContain("<pre")
  })

  it("shows each collapsed row as a muted verb beside a brighter single-line detail", () => {
    open(STACK_KEY)
    const out = html([thought(), tool(1)])
    expect(out).toContain('<span class="block truncate text-text-secondary">Shell</span>')
    expect(out).toContain('<span class="block truncate text-text-secondary">Thought</span>')
    expect(out).toContain("whitespace-nowrap text-text-primary [mask-image:linear-gradient(to_right")
    expect(out).toContain("min-w-0 flex-1 overflow-hidden")
    expect(out).toContain('aria-label="Shell cmd-1"')
  })

  it("shimmers the verb of a running row and tints a failed one", () => {
    open(STACK_KEY)
    const running = html([tool(1, null)], true)
    expect(running).toContain('data-tool-state="running"')
    expect(running).toContain('class="agent-progress-loading-text"')
    const failed = html([tool(1), tool(2, { type: "failed", reason: "boom" })])
    expect(failed).toContain('data-tool-state="failed"')
    expect(failed).toContain('<span class="block truncate text-text-destructive">Shell</span>')
  })

  it("does not make a running call without input or output expandable", () => {
    open(STACK_KEY)
    const out = html([{ type: "tool", call: 5, action: { name: "agents" }, outcome: null }, tool(1)], true)
    expect(out).toContain("List agents")
    expect(out.match(/aria-expanded/g)).toHaveLength(2)
  })

  it("renders a fetch URL as an underlined link beside the toggle, not inside it", () => {
    open(STACK_KEY)
    const fetch: Extract<PartDto, { type: "tool" }> = { type: "tool", call: 9, action: { name: "web_fetch", url: "https://arxiv.org/abs/2409.07429" }, outcome: { type: "text", text: "Title: Paper" } }
    const out = html([tool(1), fetch])
    expect(out).toContain('<a class="relative z-10 underline" href="https://arxiv.org/abs/2409.07429">https://arxiv.org/abs/2409.07429</a>')
    expect(out).toContain('aria-label="Fetch https://arxiv.org/abs/2409.07429"')
  })

  it("keeps a non-web fetch target as plain text", () => {
    open(STACK_KEY)
    const fetch: Extract<PartDto, { type: "tool" }> = { type: "tool", call: 9, action: { name: "web_fetch", url: "file:///etc/passwd" }, outcome: null }
    expect(html([tool(1), fetch])).not.toContain("<a ")
  })

  it("mounts the inner rows settled, without the entrance stretch or blur", () => {
    open(STACK_KEY)
    const out = html([tool(1), tool(2)], true)
    expect(out).not.toContain("blur(6px)")
    expect(out).not.toContain("height:0px;filter")
  })

  it("expands one inner tool in place as a flat recessed block with the unwrapped command", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2)])
    const block = out.slice(out.indexOf("data-tool-details"))
    expect(out.match(/data-tool-details/g)).toHaveLength(1)
    expect(out).toContain("rounded-lg border border-separator-border bg-background-secondary-default")
    expect(block).toContain(">cmd-2</pre>")
    expect(block).not.toContain("command")
    expect(block).not.toContain("Input")
    expect(block).toContain("Output")
    expect(block).toContain("out-2")
    expect(out.match(/>cmd-1</g)).toHaveLength(1)
  })

  it("replaces the inline preview with a right-aligned chevron once a row is open", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2)])
    expect(out).toContain('aria-expanded="true" aria-label="Shell cmd-2"')
    expect(out.match(/data-inline-detail/g)).toHaveLength(1)
    expect(out).toContain("ms-auto size-4")
  })

  it("marks an expanded failed row as failed", () => {
    open(STACK_KEY)
    open("host:1:2")
    expect(html([tool(1), tool(2, { type: "failed", reason: "boom" })])).toContain(">Failed<")
  })

  it("shows web sources as links and the raw output only when there are none", () => {
    open(STACK_KEY)
    open("host:1:3")
    const search = (text: string): Extract<PartDto, { type: "tool" }> => ({
      type: "tool",
      call: 3,
      action: { name: "web_search", query: "boardui", max_results: 3 },
      outcome: { type: "text", text },
    })
    const linked = html([tool(1), search("Title: Task list\nURL: https://www.boardui.com/components/task-list")])
    expect(linked).toContain("Sources")
    expect(linked).toContain('href="https://www.boardui.com/components/task-list"')
    expect(linked).not.toContain("Output")
    const raw = html([tool(1), search("nothing useful")])
    expect(raw).toContain("Output")
    expect(raw).not.toContain("Sources")
  })

  it("keeps a fetched page's output even when it contains links", () => {
    open(STACK_KEY)
    open("host:1:3")
    const fetch: Extract<PartDto, { type: "tool" }> = { type: "tool", call: 3, action: { name: "web_fetch", url: "https://a.dev" }, outcome: { type: "text", text: "see https://b.dev/page" } }
    const out = html([tool(1), fetch])
    expect(out).toContain("Output")
    expect(out).toContain("see https://b.dev/page")
    expect(out).not.toContain("Sources")
  })

  it("renders an image outcome inside the detail block", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2, { type: "image", data: "AAAA" })])
    expect(out).toContain('src="data:image/png;base64,AAAA"')
  })

  it("expands a failed inner tool with its error", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2, { type: "failed", reason: "exit 1: no such file" })])
    expect(out).toContain("Error")
    expect(out).toContain("exit 1: no such file")
  })

  it("expands one inner thought in place with its full text", () => {
    open(STACK_KEY)
    open(`${STACK_KEY}:1`)
    const out = html([tool(1), thought("weighing the options\nthen deciding")])
    expect(out).toContain("whitespace-pre-wrap")
    expect(out).toContain("then deciding")
    expect(out).toContain("ms-auto size-4")
    expect(out.match(/data-inline-detail/g)).toHaveLength(1)
  })

  it("never lets a long unbroken string widen a row", () => {
    open(STACK_KEY)
    const long = tool(1)
    long.action = { name: "tool_call", tool: "bash", input: JSON.stringify({ command: "x".repeat(400) }) }
    const out = html([long, tool(2)])
    expect(out).toContain("whitespace-nowrap")
    expect(out).not.toContain("x".repeat(301))
  })

  it("renders the same open state again after a remount", () => {
    open(STACK_KEY)
    open("host:1:1")
    const parts = [tool(1), tool(2)]
    expect(html(parts)).toBe(html(parts))
    expect(html(parts)).toContain("cmd-1")
  })

  it("keeps a stack's state separate from another stack's", () => {
    open(STACK_KEY)
    const other = renderToStaticMarkup(<ToolStack live={false} owner={owner} parts={[tool(1), tool(2)]} stackKey="host:1:7-0:3" />)
    expect(other).toContain('aria-expanded="false"')
  })
})
