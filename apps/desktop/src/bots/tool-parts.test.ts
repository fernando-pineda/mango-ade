import { describe, expect, it } from "vitest"

import type { ActionDto, OutcomeDto } from "./ipc"
import {
  brandOf,
  parseWebSources,
  taskRevealed,
  taskView,
  toolState,
  webQuery,
  webSearchRevealed,
  webSearchView,
  webToolKind,
  webUrl,
} from "./tool-parts"

const text = (value: string): OutcomeDto => ({ type: "text", text: value })
const call = (tool: string, input: unknown): ActionDto => ({ name: "tool_call", tool, input: JSON.stringify(input) })

describe("webToolKind", () => {
  it.each<[ActionDto, string | null]>([
    [{ name: "web_search", query: "q", max_results: 5 }, "search"],
    [{ name: "web_fetch", url: "https://a.dev" }, "fetch"],
    [call("web_search_exa", { query: "q" }), "search"],
    [call("web_fetch_exa", { url: "https://a.dev" }), "fetch"],
    [call("search_web", {}), "search"],
    [call("mcp__exa__web_search_exa", {}), "search"],
    [call("WebFetch", {}), "fetch"],
    [call("read_file", {}), null],
    [{ name: "agents" }, null],
  ])("routes %j to %s", (action, kind) => {
    expect(webToolKind(action)).toBe(kind)
  })
})

describe("web input parsing", () => {
  it("reads the query and url from the tool input", () => {
    expect(webQuery(call("web_search_exa", { query: "boardui pricing" }))).toBe("boardui pricing")
    expect(webQuery(call("search_web", { queries: ["a", "b"] }))).toBe("a, b")
    expect(webUrl(call("web_fetch_exa", { urls: ["https://a.dev/x"] }))).toBe("https://a.dev/x")
    expect(webQuery(call("web_search_exa", "not an object"))).toBeUndefined()
    expect(webQuery({ name: "tool_call", tool: "web_search", input: "{broken" })).toBeUndefined()
  })
})

describe("parseWebSources", () => {
  it("reads JSON results", () => {
    const sources = parseWebSources(JSON.stringify({ results: [{ title: "Docs", url: "https://www.github.com/a" }, { url: "https://b.dev/p" }] }))
    expect(sources).toEqual([
      { title: "Docs", domain: "www.github.com", href: "https://www.github.com/a", brand: "github" },
      { title: "b.dev", domain: "b.dev", href: "https://b.dev/p" },
    ])
  })

  it("reads labeled Title and URL blocks and drops duplicates", () => {
    const out = "Title: One\nURL: https://one.dev/a\nHighlights: x\n\nTitle: One again\nURL: https://one.dev/a\n\nTitle: Two\nURL: https://two.dev"
    expect(parseWebSources(out).map((source) => [source.title, source.href])).toEqual([
      ["One", "https://one.dev/a"],
      ["Two", "https://two.dev"],
    ])
  })

  it("falls back to markdown links, then bare urls", () => {
    expect(parseWebSources("see [Guide](https://g.dev/x) and [API](https://a.dev)").map((source) => source.title)).toEqual(["Guide", "API"])
    expect(parseWebSources("found https://c.dev/page, and https://d.dev.").map((source) => source.href)).toEqual(["https://c.dev/page", "https://d.dev"])
    expect(parseWebSources("nothing here")).toEqual([])
  })

  it("keeps only http and https links and balanced parentheses", () => {
    const out = JSON.stringify({ results: [{ title: "x", url: "javascript:alert(1)" }, { title: "y", url: "file:///etc/passwd" }, { title: "z", url: "https://ok.dev" }] })
    expect(parseWebSources(out).map((source) => source.href)).toEqual(["https://ok.dev"])
    expect(parseWebSources("URL: data:text/html,hi")).toEqual([])
    expect(parseWebSources("[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) next")[0]?.href).toBe("https://en.wikipedia.org/wiki/Foo_(bar)")
  })

  it("maps domains onto brand marks", () => {
    expect(brandOf("constructor.io")).toBeUndefined()
    expect(brandOf("old.reddit.com")).toBe("reddit")
    expect(brandOf("twitter.com")).toBe("x")
    expect(brandOf("example.com")).toBeUndefined()
  })
})

describe("webSearchView", () => {
  const search = call("web_search_exa", { query: "react" })

  it("shimmers the running search with no sources yet", () => {
    const view = webSearchView(search, null, true)
    expect(view?.live).toBe(true)
    expect(view?.steps).toHaveLength(1)
    expect(view?.steps[0]).toMatchObject({ label: "Searching the web for", query: "react" })
  })

  it("lists every parsed source with a result tally when done", () => {
    const view = webSearchView(search, text("Title: A\nURL: https://a.dev\n\nTitle: B\nURL: https://b.dev"), false)
    const step = view?.steps[0]
    expect(view?.live).toBe(false)
    expect(step?.label).toBe("Searched the web for")
    expect(step?.meta).toBe("2 results")
    expect(step?.sources).toHaveLength(2)
    expect(webSearchRevealed(view?.steps ?? [])).toBe(2)
  })

  it("keeps the query and adds the reason when it fails or is interrupted", () => {
    const failed = webSearchView(search, { type: "failed", reason: "rate limited\nretry later" }, false)
    expect(failed?.steps.map((step) => step.label)).toEqual(["Search failed for", "rate limited"])
    expect(webSearchView(search, null, false)?.steps[0]?.label).toBe("Search interrupted for")
  })

  it("turns a fetch into the page that was opened", () => {
    const fetch = call("web_fetch_exa", { url: "https://docs.dev/guide" })
    const view = webSearchView(fetch, text("Title: The guide\nbody"), false)
    expect(view?.steps[0]).toMatchObject({ label: "Fetched", query: "https://docs.dev/guide" })
    expect(view?.steps[0]?.sources).toEqual([{ title: "The guide", domain: "docs.dev", href: "https://docs.dev/guide" }])
  })

  it("drops dangling words when the query or reason is missing", () => {
    expect(webSearchView(call("web_search_exa", { search_term: "x" }), null, true)?.steps[0]?.label).toBe("Searching the web")
    expect(webSearchView(call("web_fetch_exa", { target: "x" }), { type: "failed", reason: "  " }, false)?.steps).toHaveLength(1)
    expect(webSearchView(call("web_fetch_exa", { target: "x" }), { type: "failed", reason: "  " }, false)?.steps[0]?.label).toBe("Fetch failed")
  })

  it("does not route other tools", () => {
    expect(webSearchView({ name: "agents" }, null, true)).toBeNull()
  })
})

describe("taskView", () => {
  it("shows the running title while live and the landed title when done", () => {
    const action: ActionDto = { name: "prompt_agent", agent: 7, text: "run the tests\nthen report" }
    const running = taskView(action, null, true)
    expect(running).toMatchObject({ running: true, tone: "default", title: "Prompting worker 7", runningTitle: "Prompting worker 7" })
    const done = taskView(action, text("sent"), false)
    expect(done).toMatchObject({ running: false, title: "Prompted worker 7" })
    expect(done.steps).toEqual([{ label: "run the tests", chips: [{ label: "Worker 7" }] }, { label: "sent" }])
    expect(taskRevealed(done)).toBe(3)
  })

  it("marks failures as errors with the reason as a step", () => {
    const view = taskView({ name: "read_agent", agent: 2, lines: 40 }, { type: "failed", reason: "worker is gone" }, false)
    expect(view).toMatchObject({ tone: "error", running: false, title: "Reading worker 2 failed" })
    expect(view.steps.at(-1)).toEqual({ label: "worker is gone" })
  })

  it("flags an interrupted call with no outcome", () => {
    const view = taskView({ name: "wait_agent", agent: 1, seconds: 30 }, null, false)
    expect(view.title).toBe("Waiting for worker 1 interrupted")
    expect(view.steps.at(-1)).toEqual({ label: "Stopped before it finished" })
  })

  it("describes screenshots and image outcomes", () => {
    const view = taskView({ name: "screenshot" }, { type: "image", data: "AAAA" }, false)
    expect(view.steps).toEqual([{ label: "Captured an image" }])
    expect(taskView({ name: "agents" }, null, true).steps).toEqual([])
  })

  it("pulls file, url and target chips from generic tool input", () => {
    const view = taskView(call("read_file", { path: "/repo/src/app.ts", url: "https://a.dev/x", depth: 2 }), text("ok"), false)
    expect(view.steps[0]).toEqual({
      label: "path: /repo/src/app.ts, url: https://a.dev/x, depth: 2",
      chips: [{ label: "app.ts" }, { label: "a.dev" }],
    })
    const started = taskView({ name: "create_agent", agent_name: "builder", program: "demo", args: [], cwd: "/work/mango", parent: null, prompt: null }, null, true)
    expect(started.steps[0]?.chips).toEqual([{ label: "demo" }, { label: "mango" }])
  })

  it("keeps long input to one summary line", () => {
    const view = taskView({ name: "remember", text: "x".repeat(400) }, null, true)
    expect(view.steps[0]?.label).toHaveLength(140)
  })
})

describe("toolState", () => {
  it("separates running, interrupted, failed and done", () => {
    expect(toolState(null, true)).toBe("running")
    expect(toolState(null, false)).toBe("interrupted")
    expect(toolState({ type: "failed", reason: "x" }, false)).toBe("failed")
    expect(toolState(text("x"), true)).toBe("done")
  })
})
