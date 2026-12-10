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

  it("lists every row in a bounded scrolling panel once opened, each row still collapsed", () => {
    open(STACK_KEY)
    const out = html([thought(), tool(1), tool(2)])
    expect(out).toContain('aria-expanded="true"')
    expect(out).toContain("data-tool-stack-list")
    expect(out).toContain("max-h-80")
    expect(out).toContain("overflow-y-auto")
    expect(out).toContain("border-separator-border")
    expect(out.match(/data-tool="tool_call"/g)).toHaveLength(2)
    expect(out).toContain('data-part="reasoning"')
    expect(out).not.toContain("data-tool-details")
    expect(out).not.toContain("cmd-1")
    expect(out).not.toContain("weighing the options")
  })

  it("mounts the inner rows settled, without the entrance stretch or blur", () => {
    open(STACK_KEY)
    const out = html([tool(1), tool(2)], true)
    expect(out).not.toContain("blur(6px)")
    expect(out).not.toContain("height:0px;filter")
  })

  it("expands one inner tool in place with its input and output", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2)])
    expect(out.match(/data-tool-details/g)).toHaveLength(1)
    expect(out).toContain("cmd-2")
    expect(out).toContain("out-2")
    expect(out).not.toContain("cmd-1")
  })

  it("expands a failed inner tool with its error", () => {
    open(STACK_KEY)
    open("host:1:2")
    const out = html([tool(1), tool(2, { type: "failed", reason: "exit 1: no such file" })])
    expect(out).toContain("Error")
    expect(out).toContain("exit 1: no such file")
  })

  it("expands one inner thought in place", () => {
    open(STACK_KEY)
    open(`${STACK_KEY}:1`)
    const out = html([tool(1), thought("weighing the options")])
    expect(out).toContain("weighing the options")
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
