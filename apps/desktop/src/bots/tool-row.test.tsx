import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"
import { setToolOpen, ToolRow } from "./tool-row"

const owner = { place: "host" as const, bot: 1 }

const opened: string[] = []

const openCall = (call: number) => {
  const key = `host:1:${String(call)}`
  opened.push(key)
  setToolOpen(key, true)
}

afterEach(() => {
  for (const key of opened.splice(0)) setToolOpen(key, false)
})

const html = (action: ActionDto, outcome: OutcomeDto | null, live = false, animate?: boolean) =>
  renderToStaticMarkup(<ToolRow animate={animate} live={live} owner={owner} part={{ type: "tool", call: 1, action, outcome } satisfies Extract<PartDto, { type: "tool" }>} />)

describe("ToolRow", () => {
  it("routes web search calls to the research trail with every source linked", () => {
    const out = html(
      { name: "tool_call", tool: "web_search_exa", input: JSON.stringify({ query: "boardui task list" }) },
      { type: "text", text: "Title: Task list\nURL: https://www.boardui.com/components/task-list" },
    )
    expect(out).toContain('data-tool="tool_call"')
    expect(out).toContain('data-tool-state="done"')
    expect(out).toContain("Searched the web for")
    expect(out).toContain("boardui task list")
    expect(out).toContain("1 result")
    expect(out).toContain('aria-expanded="false"')
    expect(out).not.toContain("Sources")
    expect(out).not.toContain("boardui.com")
    expect(out).not.toContain("data-tool-details")
    expect(out).not.toContain("Show input and output")
  })

  it("shimmers a live search and keeps a live task title running", () => {
    const search = html({ name: "web_search", query: "mango", max_results: 5 }, null, true)
    expect(search).toContain('data-tool-state="running"')
    expect(search).toContain('class="agent-progress-loading-text"')
    const task = html({ name: "prompt_agent", agent: 4, text: "go" }, null, true)
    expect(task).toContain('data-tool-state="running"')
    expect(task).toContain("Prompting worker 4")
    expect(task).toContain("agent-progress-loading-text")
  })

  it("renders other tools as a task with chips and the landed title", () => {
    openCall(1)
    const out = html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })
    expect(out).toContain('data-tool="prompt_agent"')
    expect(out).toContain("Prompted worker 4")
    expect(out).toContain("Worker 4")
    expect(out).toContain("run tests")
    expect(out).toContain("queued")
    expect(out).not.toContain("agent-progress-loading-text")
  })

  it("starts every call collapsed, running or finished, with no input and output behind it", () => {
    const finished = html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })
    const running = html({ name: "prompt_agent", agent: 4, text: "run tests" }, null, true)
    for (const out of [finished, running]) {
      expect(out).toContain('aria-expanded="false"')
      expect(out).not.toContain('aria-expanded="true"')
      expect(out).toContain('inert=""')
      expect(out).not.toContain("data-tool-details")
    }
  })

  it("does not mount the steps behind a collapsed call", () => {
    const finished = html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })
    const running = html({ name: "prompt_agent", agent: 4, text: "run tests" }, null, true)
    for (const out of [finished, running]) {
      expect(out).toContain("Prompt")
      expect(out).not.toContain("<ul")
      expect(out).not.toContain("run tests")
      expect(out).not.toContain("Worker 4")
    }
    openCall(1)
    expect(html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })).toContain("<ul")
  })

  it("starts a collapsed call at its final height, not stretched open", () => {
    const out = html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })
    expect(out).toContain('style="height:0px;opacity:0"')
  })

  it("keeps a single collapsed header compact so the chevron sits beside the title", () => {
    const task = html({ name: "prompt_agent", agent: 4, text: "run tests" }, { type: "text", text: "queued" })
    expect(task).toContain("w-fit max-w-full")
    expect(task).not.toContain("group flex w-full")
    const search = html({ name: "web_search", query: "q", max_results: 3 }, { type: "text", text: "Title: A\nURL: https://a.dev/x" })
    expect(search).toContain("relative flex w-fit max-w-full items-start gap-1")
  })

  it("plays the entrance reveal only while the call is live, and never for settled history", () => {
    const action: ActionDto = { name: "prompt_agent", agent: 4, text: "run tests" }
    expect(html(action, null, true)).toContain("blur(6px)")
    expect(html(action, { type: "text", text: "queued" })).not.toContain("blur(6px)")
    expect(html(action, { type: "text", text: "queued" })).toContain("opacity:1;height:auto")
    expect(html(action, null, true, false)).not.toContain("blur(6px)")
    expect(html(action, { type: "text", text: "queued" }, false, true)).toContain("blur(6px)")
    const search: ActionDto = { name: "web_search", query: "q", max_results: 3 }
    expect(html(search, null, true)).toContain("blur(6px)")
    expect(html(search, { type: "text", text: "Title: A\nURL: https://a.dev/x" })).not.toContain("blur(6px)")
  })

  it("marks a failed call with the error tone and reason", () => {
    openCall(1)
    const out = html({ name: "wait_agent", agent: 9, seconds: 5 }, { type: "failed", reason: "worker is gone" })
    expect(out).toContain('data-tool-state="failed"')
    expect(out).toContain("Waiting for worker 9 failed")
    expect(out).toContain("text-text-destructive")
    expect(out).toContain("worker is gone")
  })

  it("contains long unbroken text so mobile never scrolls sideways", () => {
    openCall(1)
    const out = html({ name: "tool_call", tool: "read_file", input: JSON.stringify({ path: "a".repeat(300) }) }, null, true)
    expect(out).toContain("wrap-anywhere")
    expect(out).toContain("min-w-0")
  })

  it("shows a standalone call's details on a quiet rail in a flat recessed block, not a floating card", () => {
    openCall(1)
    const out = html({ name: "tool_call", tool: "bash", input: JSON.stringify({ command: "ls -la" }) }, { type: "text", text: "total 0" })
    const rail = out.slice(out.indexOf("ms-2 border-s"))
    expect(rail).toContain("ms-2 border-s border-separator-border ps-3.5")
    expect(rail).toContain("rounded-lg border border-separator-border bg-background-secondary-default")
    expect(rail).toContain(">ls -la</pre>")
    expect(rail).toContain("total 0")
    expect(out).not.toContain("bg-background-primary-default px-2.5")
    expect(out).not.toContain("ms-6")
  })

  it("shows no rail for a call with nothing to reveal", () => {
    openCall(1)
    expect(html({ name: "agents" }, null, true)).not.toContain("data-tool-details")
  })

  it("keeps source links out of the page until the search is expanded", () => {
    const out = html(
      { name: "tool_call", tool: "web_search_exa", input: JSON.stringify({ query: "q" }) },
      { type: "text", text: "Title: A\nURL: https://a.dev/x" },
    )
    expect(out).toContain('aria-label="Show details"')
    expect(out).not.toContain("https://a.dev/x")
  })
})
