import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"
import { ToolRow } from "./tool-row"

const owner = { place: "host" as const, bot: 1 }

const html = (action: ActionDto, outcome: OutcomeDto | null, live = false) =>
  renderToStaticMarkup(<ToolRow live={live} owner={owner} part={{ type: "tool", call: 1, action, outcome } satisfies Extract<PartDto, { type: "tool" }>} />)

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

  it("marks a failed call with the error tone and reason", () => {
    const out = html({ name: "wait_agent", agent: 9, seconds: 5 }, { type: "failed", reason: "worker is gone" })
    expect(out).toContain('data-tool-state="failed"')
    expect(out).toContain("Waiting for worker 9 failed")
    expect(out).toContain("text-text-destructive")
    expect(out).toContain("worker is gone")
  })

  it("contains long unbroken text so mobile never scrolls sideways", () => {
    const out = html({ name: "tool_call", tool: "read_file", input: JSON.stringify({ path: "a".repeat(300) }) }, null, true)
    expect(out).toContain("wrap-anywhere")
    expect(out).toContain("min-w-0")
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
