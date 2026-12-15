import { describe, expect, it } from "vitest"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"
import {
  brandOf,
  groupParts,
  inlineView,
  parseWebSources,
  runningTitle,
  shellCommand,
  stackSummary,
  type StackPart,
  taskRevealed,
  taskView,
  toolExpandable,
  toolState,
  webQuery,
  webSearchRevealed,
  webSearchView,
  webSources,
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

  it("titles browser snapshots and batched browser actions", () => {
    const acting = taskView({ name: "browser_act", summary: "fill e2, click e6" }, null, true)
    expect(acting).toMatchObject({ title: "Acting on the page", running: true })
    expect(acting.steps[0]).toEqual({ label: "fill e2, click e6" })
    const read = taskView({ name: "browser_snapshot", diff: true }, text("no changes in view"), false)
    expect(read).toMatchObject({ title: "Read the page", running: false })
    expect(read.steps[0]).toEqual({ label: "changes only" })
    const failed = taskView({ name: "browser_act", summary: "click e9" }, { type: "failed", reason: "step 1 of 1 (click e9) failed: e9 is covered" }, false)
    expect(failed).toMatchObject({ tone: "error", title: "Acting on the page failed" })
  })

  it("titles saved flows, page requests, the site API and page tools", () => {
    const flow = taskView({ name: "browser_flow", summary: 'run flow "search"' }, text("ran flow"), false)
    expect(flow).toMatchObject({ title: "Used a saved flow", running: false })
    expect(flow.steps[0]).toEqual({ label: 'run flow "search"' })
    const fetched = taskView({ name: "browser_fetch", method: "POST", url: "https://shop.example/api/cart" }, null, true)
    expect(fetched).toMatchObject({ title: "Calling the site's API", running: true })
    expect(fetched.steps[0]).toEqual({ label: "POST https://shop.example/api/cart", chips: [{ label: "shop.example" }] })
    expect(taskView({ name: "browser_network", filter: null }, text("2 of 2"), false).title).toBe("Read the page's requests")
    expect(taskView({ name: "browser_page_tools", tool: null }, text("1 page tools"), false).title).toBe("Listed the page's tools")
    expect(taskView({ name: "browser_page_tools", tool: "search_flights" }, null, true).title).toBe("Using page tool search_flights")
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

const tool = (callId: number, outcome: OutcomeDto | null = text("ok"), action: ActionDto = call("bash", { command: "ls" })): Extract<PartDto, { type: "tool" }> => ({ type: "tool", call: callId, action, outcome })
const thought = (value = "hm"): Extract<PartDto, { type: "reasoning" }> => ({ type: "reasoning", text: value })
const said: PartDto = { type: "text", text: "done" }
const shape = (parts: readonly PartDto[]) => groupParts(parts).map((group) => (group.type === "stack" ? `stack@${String(group.index)}x${String(group.parts.length)}` : `${group.part.type}@${String(group.index)}`))

describe("groupParts", () => {
  it("keeps an isolated tool or thought as a plain part", () => {
    expect(shape([tool(1)])).toEqual(["tool@0"])
    expect(shape([thought()])).toEqual(["reasoning@0"])
    expect(shape([thought(), said, tool(1)])).toEqual(["reasoning@0", "text@1", "tool@2"])
  })

  it("stacks two or more consecutive tools and thoughts, mixed or not", () => {
    expect(shape([tool(1), tool(2)])).toEqual(["stack@0x2"])
    expect(shape([thought(), tool(1), tool(2), thought()])).toEqual(["stack@0x4"])
    expect(shape([thought(), tool(1)])).toEqual(["stack@0x2"])
  })

  it("splits runs on text, ui, image, video and file parts and keeps their order", () => {
    const ui: PartDto = { type: "ui", component: { kind: "callout", tone: "success", title: "t", body: "b" } }
    const image: PartDto = { type: "image", mimeType: "image/png", data: "AA==" }
    const file: PartDto = { type: "file", attachmentId: "", mimeType: "text/plain", name: "a.txt", size: 1 }
    const video: PartDto = { type: "video", attachmentId: "", mimeType: "video/mp4", size: 1 }
    expect(shape([tool(1), tool(2), said, tool(3), tool(4), tool(5), ui, tool(6), image, thought(), file, video, thought(), thought()])).toEqual([
      "stack@0x2",
      "text@2",
      "stack@3x3",
      "ui@6",
      "tool@7",
      "image@8",
      "reasoning@9",
      "file@10",
      "video@11",
      "stack@12x2",
    ])
  })

  it("returns nothing for no parts", () => {
    expect(groupParts([])).toEqual([])
  })
})

describe("stackSummary", () => {
  const stack = (...parts: StackPart[]) => parts

  it("counts finished tools with a singular and plural noun", () => {
    expect(stackSummary(stack(tool(1), tool(2)), false)).toEqual({ label: "Ran 2 tools", running: false, failed: 0 })
    expect(stackSummary(stack(...Array.from({ length: 24 }, (_, index) => tool(index))), false).label).toBe("Ran 24 tools")
  })

  it("leads with Thought when thoughts are part of the run", () => {
    expect(stackSummary(stack(thought(), tool(1)), false).label).toBe("Thought · 1 tool")
    expect(stackSummary(stack(tool(1), thought(), tool(2), tool(3)), false).label).toBe("Thought · 3 tools")
    expect(stackSummary(stack(thought(), thought()), false).label).toBe("Thought")
  })

  it("shows the active tool with progress while it runs", () => {
    const running = stackSummary(stack(tool(1), tool(2), tool(3, null)), true)
    expect(running).toEqual({ label: "Running bash · 2/3", running: true, failed: 0 })
    expect(stackSummary(stack(tool(1), tool(2, null, { name: "web_search", query: "q", max_results: 3 })), true).label).toBe("Searching the web · 1/2")
    expect(stackSummary(stack(tool(1), tool(2, null, call("web_fetch_exa", { url: "https://a.dev" }))), true).label).toBe("Fetching a page · 1/2")
  })

  it("shows thinking while the live run ends on a thought", () => {
    expect(stackSummary(stack(tool(1), thought()), true)).toEqual({ label: "Thinking · 1/1", running: true, failed: 0 })
    expect(stackSummary(stack(thought(), thought()), true).label).toBe("Thinking")
  })

  it("settles once the last live tool has its outcome, and ignores a dead call that never finished", () => {
    expect(stackSummary(stack(tool(1), tool(2)), true).running).toBe(false)
    expect(stackSummary(stack(tool(1), tool(2, null)), false)).toEqual({ label: "Ran 2 tools", running: false, failed: 0 })
  })

  it("counts failed tools", () => {
    const failed: OutcomeDto = { type: "failed", reason: "boom" }
    expect(stackSummary(stack(tool(1, failed), tool(2), tool(3, failed)), false)).toEqual({ label: "Ran 3 tools", running: false, failed: 2 })
  })
})

describe("runningTitle", () => {
  it("names web tools by what they do and everything else by its task title", () => {
    expect(runningTitle(call("web_search_exa", { query: "q" }))).toBe("Searching the web")
    expect(runningTitle({ name: "web_fetch", url: "https://a.dev" })).toBe("Fetching a page")
    expect(runningTitle(call("read_file", {}))).toBe("Running read_file")
    expect(runningTitle({ name: "prompt_agent", agent: 4, text: "go" })).toBe("Prompting worker 4")
  })
})

describe("inlineView", () => {
  it.each<[string, ActionDto, string, string]>([
    ["bash command", call("bash", { command: "ls -la\npwd" }), "Shell", "ls -la"],
    ["prefixed shell", call("mcp__desk__run_command", { cmd: ["git", "status"] }), "Shell", "git status"],
    ["read files", call("read_multiple_files", { paths: ["/a/src/surfaces.rs", "/a/src/recipes.rs"] }), "Read", "surfaces.rs, recipes.rs"],
    ["read one", call("read_file", { file_path: "/repo/src/main.rs" }), "Read", "main.rs"],
    ["edit", call("replace_file_content", { TargetFile: "x", target_file: "/repo/a.ts" }), "Edit", "a.ts"],
    ["write", call("write_file", { path: "/repo/b.ts", content: "..." }), "Write", "b.ts"],
    ["search call", call("web_search_exa", { query: "boardui" }), "Search web", "boardui"],
    ["search action", { name: "web_search", query: "mango", max_results: 3 }, "Search web", "mango"],
    ["generic", call("mcp__github__list_issues", { repo: "mango", state: "open" }), "List issues", "repo: mango, state: open"],
    ["generic without args", call("ping", {}), "Ping", "{}"],
    ["agents", { name: "agents" }, "List agents", ""],
    ["create agent", { name: "create_agent", agent_name: "fixer", program: "claude", args: [], cwd: null, parent: null, prompt: null }, "Start agent", "fixer"],
    ["prompt", { name: "prompt_agent", agent: 4, text: "run tests\nnow" }, "Prompt", "worker 4 · run tests"],
    ["read agent", { name: "read_agent", agent: 4, lines: 50 }, "Read", "worker 4"],
    ["wait", { name: "wait_agent", agent: 4, seconds: 5 }, "Wait", "worker 4 · 5 s"],
    ["remember", { name: "remember", text: "likes tea" }, "Remember", "likes tea"],
    ["forget", { name: "forget", number: 3 }, "Forget", "memory 3"],
    ["browser open", { name: "browser_open", url: "https://a.dev" }, "Open", "https://a.dev"],
    ["screenshot", { name: "screenshot" }, "Screenshot", ""],
    ["computer", { name: "computer", summary: "click Save" }, "Computer", "click Save"],
    ["message", { name: "message_bot", target: "Ada", text: "hi" }, "Message", "Ada · hi"],
  ])("maps %s", (_name, action, verb, detail) => {
    expect(inlineView(action)).toMatchObject({ verb, detail, href: null })
  })

  it("links a fetched web URL and leaves other schemes as text", () => {
    expect(inlineView({ name: "web_fetch", url: "https://arxiv.org/abs/2409.07429" })).toEqual({ verb: "Fetch", detail: "https://arxiv.org/abs/2409.07429", href: "https://arxiv.org/abs/2409.07429" })
    expect(inlineView(call("web_fetch_exa", { urls: ["https://a.dev/x"] })).href).toBe("https://a.dev/x")
    expect(inlineView({ name: "web_fetch", url: "javascript:alert(1)" }).href).toBeNull()
    expect(inlineView(call("web_fetch_exa", { urls: ["https://a.dev/x", "https://b.dev/y"] })).href).toBeNull()
  })

  it("clips a very long detail before it reaches the DOM", () => {
    expect(inlineView(call("bash", { command: "x".repeat(900) })).detail).toHaveLength(300)
  })
})

describe("shellCommand", () => {
  it("unwraps the command of a shell tool and ignores other tools", () => {
    expect(shellCommand(call("bash", { command: "echo hi\nls", cwd: "/tmp" }))).toBe("echo hi\nls")
    expect(shellCommand(call("read_file", { path: "/a" }))).toBeNull()
    expect(shellCommand(call("bash", { other: 1 }))).toBeNull()
  })
})

describe("toolExpandable", () => {
  it("needs an input or an outcome to reveal", () => {
    expect(toolExpandable({ name: "agents" }, null)).toBe(false)
    expect(toolExpandable({ name: "agents" }, text("ok"))).toBe(true)
    expect(toolExpandable(call("bash", { command: "ls" }), null)).toBe(true)
  })
})

describe("webSources", () => {
  it("parses links for searches only, so a fetched page keeps its output", () => {
    const out = text("Title: A\nURL: https://a.dev/x")
    expect(webSources({ name: "web_search", query: "q", max_results: 1 }, out)).toHaveLength(1)
    expect(webSources({ name: "web_fetch", url: "https://a.dev" }, out)).toEqual([])
    expect(webSources(call("bash", { command: "ls" }), out)).toEqual([])
    expect(webSources({ name: "web_search", query: "q", max_results: 1 }, { type: "failed", reason: "x" })).toEqual([])
  })
})
