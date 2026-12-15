import {
  RiAddCircleLine,
  RiBookmarkLine,
  RiCameraLine,
  RiComputerLine,
  RiCursorLine,
  RiDeleteBinLine,
  RiGlobalLine,
  RiMessage3Line,
  RiPlayLine,
  RiSearchLine,
  RiSendPlaneLine,
  RiTeamLine,
  RiTerminalBoxLine,
  RiTimerLine,
  RiToolsLine,
  RiWindowLine,
} from "@remixicon/react"
import type { ComponentType } from "react"

import type { TaskListChip, TaskListStep, TaskListTask } from "@/components/application/task-list/task-list"
import type { WebSearchBrand, WebSearchSource, WebSearchStep } from "@/components/application/web-search/web-search"
import { SOCIAL_PROVIDERS } from "@/components/base/social-button/social-providers"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"

export type ToolState = "running" | "done" | "failed" | "interrupted"
export type WebToolKind = "search" | "fetch"
type Args = Readonly<Record<string, unknown>>
type Glyph = ComponentType<{ className?: string }>

const SUMMARY_LIMIT = 140
const INLINE_LIMIT = 300
const CHIP_LIMIT = 4
const SEARCH_TOOL = /^(web_?search|search_web)(_|$)/
const FETCH_TOOL = /^(web_?fetch|fetch_web)(_|$)/
const SHELL_TOOL = /^(bash|shell|sh|exec|exec_command|execute|execute_bash|execute_command|run_bash|run_command|run_shell_command|run_terminal_cmd|shell_command|terminal)$/
const READ_TOOL = /^(read|read_file|read_files|read_text_file|read_multiple_files|view|view_file|open_file)$/
const EDIT_TOOL = /^(edit|edit_file|multi_edit|multiedit|replace_file_content|str_replace|str_replace_editor|apply_patch|update_file)$/
const WRITE_TOOL = /^(write|write_file|create_file|write_to_file)$/
const COMMAND_KEYS = ["command", "cmd", "script", "shell_command"]
const FILE_KEY = /(^|_)(path|paths|file|files|filename|file_name)$/
const QUERY_KEYS = ["query", "q", "search_query", "queries"]
const URL_KEYS = ["url", "urls", "uri", "link"]
const PATH_KEY = /(^|_)(path|paths|file|files|dir|cwd|folder)$/
const BRAND_ALIASES: ReadonlyMap<string, WebSearchBrand> = new Map([
  ["twitter", "x"],
  ["fb", "facebook"],
  ["ig", "instagram"],
])

export function toolTitle(action: ActionDto): string {
  switch (action.name) {
    case "agents":
      return "List workers"
    case "prompt_agent":
      return `Prompt worker ${String(action.agent)}`
    case "read_agent":
      return `Read worker ${String(action.agent)}`
    case "wait_agent":
      return `Wait for worker ${String(action.agent)}`
    case "remember":
      return "Remember"
    case "forget":
      return `Forget memory ${String(action.number)}`
    case "browser_open":
      return "Open in browser"
    case "browser_snapshot":
      return "Read the page"
    case "browser_act":
      return "Act on the page"
    case "browser_flow":
      return "Use a saved flow"
    case "browser_fetch":
      return "Call the site's API"
    case "browser_network":
      return "Read the page's requests"
    case "browser_page_tools":
      return action.tool === null ? "List the page's tools" : `Use page tool ${action.tool}`
    case "screenshot":
      return "Take a screenshot"
    case "computer":
      return "Use the computer"
    case "web_search":
      return "Search the web"
    case "web_fetch":
      return "Fetch a page"
    case "create_agent":
      return `Start worker ${action.agent_name}`
    case "message_bot":
      return `Message ${action.target}`
    case "tool_call":
      return action.tool
  }
}

export function toolInput(action: ActionDto): string {
  switch (action.name) {
    case "agents":
    case "screenshot":
      return ""
    case "prompt_agent":
    case "remember":
    case "message_bot":
      return action.text
    case "read_agent":
      return `${String(action.lines)} lines`
    case "wait_agent":
      return `${String(action.seconds)} s`
    case "forget":
      return String(action.number)
    case "browser_open":
    case "web_fetch":
      return action.url
    case "computer":
    case "browser_act":
    case "browser_flow":
      return action.summary
    case "browser_fetch":
      return `${action.method} ${action.url}`
    case "browser_network":
      return action.filter ?? ""
    case "browser_page_tools":
      return action.tool ?? ""
    case "browser_snapshot":
      return action.diff ? "changes only" : ""
    case "web_search":
      return action.query
    case "create_agent":
      return [action.program, ...action.args].join(" ") + (action.prompt === null ? "" : `\n\n${action.prompt}`)
    case "tool_call":
      return action.input
  }
}

export function toolExpandable(action: ActionDto, outcome: OutcomeDto | null): boolean {
  return toolInput(action) !== "" || outcome !== null
}

export function toolState(outcome: OutcomeDto | null, live: boolean): ToolState {
  if (outcome === null) return live ? "running" : "interrupted"
  return outcome.type === "failed" ? "failed" : "done"
}

function toolSlug(tool: string): string {
  return (tool.split("__").at(-1) ?? tool).toLowerCase().replaceAll(/[\s-]+/g, "_")
}

export function webToolKind(action: ActionDto): WebToolKind | null {
  if (action.name === "web_search") return "search"
  if (action.name === "web_fetch") return "fetch"
  if (action.name !== "tool_call") return null
  const slug = toolSlug(action.tool)
  if (SEARCH_TOOL.test(slug)) return "search"
  return FETCH_TOOL.test(slug) ? "fetch" : null
}

function parseArgs(action: ActionDto): Args {
  if (action.name !== "tool_call") return {}
  try {
    const parsed: unknown = JSON.parse(action.input)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Args) : {}
  } catch {
    return {}
  }
}

function firstText(value: unknown): string | undefined {
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "string") return value.trim() === "" ? undefined : value.trim()
  if (Array.isArray(value)) {
    const texts = value.flatMap((item) => firstText(item) ?? [])
    return texts.length === 0 ? undefined : texts.join(", ")
  }
  return undefined
}

function pickText(args: Args, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const text = firstText(args[key])
    if (text !== undefined) return text
  }
  return undefined
}

function oneLine(text: string, limit = SUMMARY_LIMIT): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "")?.trim() ?? ""
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

function webHostOf(url: string): string | null {
  return /^https?:\/\//i.test(url) ? hostOf(url) : null
}

function basename(path: string): string {
  return path.replace(/[/\\]+$/, "").split(/[/\\]/).at(-1) ?? path
}

export function webQuery(action: ActionDto): string | undefined {
  if (action.name === "web_search") return action.query
  return pickText(parseArgs(action), QUERY_KEYS)
}

export function webUrl(action: ActionDto): string | undefined {
  if (action.name === "web_fetch") return action.url
  return pickText(parseArgs(action), URL_KEYS)
}

export function brandOf(domain: string): WebSearchBrand | undefined {
  const label = domain.toLowerCase().replace(/^www\./, "").split(".").at(-2)
  if (label === undefined) return undefined
  const alias = BRAND_ALIASES.get(label)
  if (alias !== undefined) return alias
  return Object.hasOwn(SOCIAL_PROVIDERS, label) ? (label as WebSearchBrand) : undefined
}

function toSource(title: string | undefined, href: string): WebSearchSource | null {
  const domain = webHostOf(href)
  if (domain === null || domain === "") return null
  const brand = brandOf(domain)
  const source: WebSearchSource = { title: title !== undefined && title !== "" ? title : domain, domain, href }
  if (brand !== undefined) source.brand = brand
  return source
}

function jsonResults(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== "object" || value === null) return []
  for (const key of ["results", "sources", "items", "data", "organic"]) {
    const nested = (value as Args)[key]
    if (Array.isArray(nested)) return nested
  }
  return []
}

function sourcesFromJson(text: string): WebSearchSource[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  return jsonResults(parsed).flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const entry = item as Args
    const href = pickText(entry, ["url", "link", "href"])
    const title = pickText(entry, ["title", "name"])
    const source = href === undefined ? null : toSource(title, href)
    return source === null ? [] : [source]
  })
}

function sourcesFromLabeledText(text: string): WebSearchSource[] {
  const sources: WebSearchSource[] = []
  let title: string | undefined
  for (const line of text.split("\n")) {
    const heading = /^\s*title:\s*(.+)$/i.exec(line)
    if (heading !== null) {
      title = heading[1]?.trim()
      continue
    }
    const link = /^\s*url:\s*(\S+)/i.exec(line)
    if (link === null) continue
    const source = toSource(title, link[1] ?? "")
    if (source !== null) sources.push(source)
    title = undefined
  }
  return sources
}

function sourcesFromLinks(text: string): WebSearchSource[] {
  const markdown = [...text.matchAll(/\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g)].flatMap((match) => {
    const source = toSource(match[1], match[2] ?? "")
    return source === null ? [] : [source]
  })
  if (markdown.length > 0) return markdown
  return [...text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)].flatMap((match) => {
    const source = toSource(undefined, match[0].replace(/[.,;]+$/, ""))
    return source === null ? [] : [source]
  })
}

export function parseWebSources(text: string): WebSearchSource[] {
  const trimmed = text.trim()
  const found = [sourcesFromJson, sourcesFromLabeledText, sourcesFromLinks].reduce<WebSearchSource[]>(
    (current, parse) => (current.length > 0 ? current : parse(trimmed)),
    [],
  )
  const seen = new Set<string>()
  return found.filter((source) => {
    const key = source.href ?? source.title
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`
}

function failureStep(outcome: OutcomeDto | null): WebSearchStep[] {
  const reason = outcome?.type === "failed" ? oneLine(outcome.reason) : ""
  return reason === "" ? [] : [{ label: reason, icon: RiGlobalLine }]
}

export function webSources(action: ActionDto, outcome: OutcomeDto | null): WebSearchSource[] {
  return webToolKind(action) !== "search" || outcome?.type !== "text" ? [] : parseWebSources(outcome.text)
}

export function firstLine(text: string): string {
  return oneLine(text, INLINE_LIMIT)
}

export type WebSearchView = { steps: WebSearchStep[]; live: boolean }

export function webSearchView(action: ActionDto, outcome: OutcomeDto | null, live: boolean): WebSearchView | null {
  const kind = webToolKind(action)
  if (kind === null) return null
  const state = toolState(outcome, live)
  const text = outcome?.type === "text" ? outcome.text : ""
  if (kind === "search") {
    const query = webQuery(action)
    const base = { running: "Searching the web", done: "Searched the web", failed: "Search failed", interrupted: "Search interrupted" }[state]
    const label = query === undefined ? base : `${base} for`
    const sources = state === "done" ? parseWebSources(text) : []
    const step: WebSearchStep = { label, icon: RiSearchLine }
    if (query !== undefined) step.query = query
    if (sources.length > 0) {
      step.meta = plural(sources.length, "result")
      step.sources = sources
    }
    return { steps: [step, ...failureStep(outcome)], live: state === "running" }
  }
  const url = webUrl(action)
  const base = { running: "Fetching", done: "Fetched", failed: "Fetch failed", interrupted: "Fetch interrupted" }[state]
  const label = url !== undefined && (state === "failed" || state === "interrupted") ? `${base} for` : base
  const step: WebSearchStep = { label, icon: RiGlobalLine }
  if (url !== undefined) {
    step.query = url
    const page = state === "done" ? toSource(oneLine(/^\s*title:\s*(.+)$/im.exec(text)?.[1] ?? ""), url) : null
    if (page !== null) step.sources = [page]
  }
  return { steps: [step, ...failureStep(outcome)], live: state === "running" }
}

const WORKING_TITLES = {
  agents: { running: "Listing workers", done: "Listed workers", icon: RiTeamLine },
  remember: { running: "Remembering", done: "Remembered", icon: RiBookmarkLine },
  browser_open: { running: "Opening in the browser", done: "Opened in the browser", icon: RiWindowLine },
  browser_snapshot: { running: "Reading the page", done: "Read the page", icon: RiWindowLine },
  browser_act: { running: "Acting on the page", done: "Acted on the page", icon: RiCursorLine },
  browser_flow: { running: "Using a saved flow", done: "Used a saved flow", icon: RiPlayLine },
  browser_fetch: { running: "Calling the site's API", done: "Called the site's API", icon: RiGlobalLine },
  browser_network: { running: "Reading the page's requests", done: "Read the page's requests", icon: RiWindowLine },
  screenshot: { running: "Taking a screenshot", done: "Took a screenshot", icon: RiCameraLine },
  computer: { running: "Using the computer", done: "Used the computer", icon: RiComputerLine },
} as const

type TaskTitles = { running: string; done: string; icon: Glyph }

function taskTitles(action: ActionDto): TaskTitles {
  switch (action.name) {
    case "agents":
    case "remember":
    case "browser_open":
    case "browser_snapshot":
    case "browser_act":
    case "browser_flow":
    case "browser_fetch":
    case "browser_network":
    case "screenshot":
    case "computer":
      return WORKING_TITLES[action.name]
    case "browser_page_tools":
      return action.tool === null
        ? { running: "Listing the page's tools", done: "Listed the page's tools", icon: RiToolsLine }
        : { running: `Using page tool ${action.tool}`, done: `Used page tool ${action.tool}`, icon: RiToolsLine }
    case "prompt_agent":
      return { running: `Prompting worker ${String(action.agent)}`, done: `Prompted worker ${String(action.agent)}`, icon: RiSendPlaneLine }
    case "read_agent":
      return { running: `Reading worker ${String(action.agent)}`, done: `Read worker ${String(action.agent)}`, icon: RiTerminalBoxLine }
    case "wait_agent":
      return { running: `Waiting for worker ${String(action.agent)}`, done: `Waited for worker ${String(action.agent)}`, icon: RiTimerLine }
    case "forget":
      return { running: `Forgetting memory ${String(action.number)}`, done: `Forgot memory ${String(action.number)}`, icon: RiDeleteBinLine }
    case "create_agent":
      return { running: `Starting worker ${action.agent_name}`, done: `Started worker ${action.agent_name}`, icon: RiAddCircleLine }
    case "message_bot":
      return { running: `Messaging ${action.target}`, done: `Messaged ${action.target}`, icon: RiMessage3Line }
    case "web_search":
    case "web_fetch":
      return { running: toolTitle(action), done: toolTitle(action), icon: RiGlobalLine }
    case "tool_call":
      return { running: `Running ${action.tool}`, done: `Ran ${action.tool}`, icon: RiToolsLine }
  }
}

function chipsFor(action: ActionDto): TaskListChip[] {
  switch (action.name) {
    case "prompt_agent":
    case "read_agent":
    case "wait_agent":
      return [{ label: `Worker ${String(action.agent)}` }]
    case "browser_open":
    case "browser_fetch":
      return [{ label: hostOf(action.url) ?? action.url }]
    case "create_agent":
      return [{ label: action.program }, ...(action.cwd === null ? [] : [{ label: basename(action.cwd) }])]
    case "message_bot":
      return [{ label: action.target }]
    case "tool_call":
      return Object.entries(parseArgs(action)).flatMap(([key, value]) => {
        const text = firstText(value)
        if (text === undefined) return []
        if (URL_KEYS.includes(key)) return [{ label: hostOf(text) ?? text }]
        return PATH_KEY.test(key) ? [{ label: basename(text) }] : []
      })
    default:
      return []
  }
}

function describeInput(action: ActionDto, limit = SUMMARY_LIMIT): string {
  if (action.name === "tool_call") {
    const pairs = Object.entries(parseArgs(action)).flatMap(([key, value]) => {
      const text = firstText(value)
      return text === undefined ? [] : [`${key}: ${oneLine(text, 60)}`]
    })
    if (pairs.length > 0) return oneLine(pairs.join(", "), limit)
  }
  return oneLine(toolInput(action), limit)
}

function commandText(args: Args): string | undefined {
  for (const key of COMMAND_KEYS) {
    const value = args[key]
    if (typeof value === "string" && value.trim() !== "") return value
    if (Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string")) return value.join(" ")
  }
  return undefined
}

export function shellCommand(action: ActionDto): string | null {
  if (action.name !== "tool_call" || !SHELL_TOOL.test(toolSlug(action.tool))) return null
  return commandText(parseArgs(action)) ?? null
}

function fileTargets(args: Args): string {
  const names = Object.entries(args).flatMap(([key, value]) => {
    if (!FILE_KEY.test(key)) return []
    const paths = Array.isArray(value) ? value : [value]
    return paths.flatMap((path) => (typeof path === "string" && path.trim() !== "" ? [basename(path.trim())] : []))
  })
  return [...new Set(names)].join(", ")
}

export function webHref(url: string): string | null {
  return /^https?:\/\/\S+$/i.test(url) ? url : null
}

export type InlineView = { verb: string; detail: string; href: string | null }

function humanize(tool: string): string {
  const words = toolSlug(tool).replaceAll("_", " ").trim()
  return words === "" ? tool : `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

function plain(verb: string, detail = ""): InlineView {
  return { verb, detail: oneLine(detail, INLINE_LIMIT), href: null }
}

function fetchInline(url: string): InlineView {
  return { verb: "Fetch", detail: oneLine(url, INLINE_LIMIT), href: webHref(url) }
}

function genericInline(action: Extract<ActionDto, { name: "tool_call" }>): InlineView {
  const kind = webToolKind(action)
  if (kind === "search") return plain("Search web", webQuery(action))
  if (kind === "fetch") return fetchInline(webUrl(action) ?? "")
  const slug = toolSlug(action.tool)
  const args = parseArgs(action)
  const command = SHELL_TOOL.test(slug) ? commandText(args) : undefined
  if (command !== undefined) return plain("Shell", command)
  const targets = fileTargets(args)
  const fileVerb = READ_TOOL.test(slug) ? "Read" : EDIT_TOOL.test(slug) ? "Edit" : WRITE_TOOL.test(slug) ? "Write" : null
  if (fileVerb !== null && targets !== "") return plain(fileVerb, targets)
  return plain(humanize(action.tool), describeInput(action, INLINE_LIMIT))
}

export function inlineView(action: ActionDto): InlineView {
  switch (action.name) {
    case "agents":
      return plain("List agents")
    case "create_agent":
      return plain("Start agent", action.agent_name)
    case "prompt_agent":
      return plain("Prompt", `worker ${String(action.agent)} · ${oneLine(action.text, 120)}`)
    case "read_agent":
      return plain("Read", `worker ${String(action.agent)}`)
    case "wait_agent":
      return plain("Wait", `worker ${String(action.agent)} · ${String(action.seconds)} s`)
    case "remember":
      return plain("Remember", action.text)
    case "forget":
      return plain("Forget", `memory ${String(action.number)}`)
    case "browser_open":
      return plain("Open", action.url)
    case "browser_snapshot":
      return plain("Snapshot", action.diff ? "changes only" : "")
    case "browser_act":
    case "browser_flow":
      return plain("Browser", action.summary)
    case "browser_fetch":
      return plain("Request", `${action.method} ${action.url}`)
    case "browser_network":
      return plain("Network", action.filter ?? "")
    case "browser_page_tools":
      return plain("Page tool", action.tool ?? "list")
    case "screenshot":
      return plain("Screenshot")
    case "computer":
      return plain("Computer", action.summary)
    case "message_bot":
      return plain("Message", `${action.target} · ${oneLine(action.text, 120)}`)
    case "tool_call":
      return genericInline(action)
    case "web_search":
      return plain("Search web", action.query)
    case "web_fetch":
      return fetchInline(action.url)
  }
}

function resultLabel(outcome: OutcomeDto): string {
  if (outcome.type === "image") return "Captured an image"
  if (outcome.type === "failed") return oneLine(outcome.reason)
  const summary = oneLine(outcome.text)
  return summary === "" ? "Done" : summary
}

export function taskView(action: ActionDto, outcome: OutcomeDto | null, live: boolean): TaskListTask {
  const state = toolState(outcome, live)
  const titles = taskTitles(action)
  const input = describeInput(action)
  const steps: TaskListStep[] = []
  if (input !== "") {
    const chips = chipsFor(action).slice(0, CHIP_LIMIT)
    steps.push(chips.length === 0 ? { label: input } : { label: input, chips })
  }
  if (outcome !== null) steps.push({ label: resultLabel(outcome) })
  if (state === "interrupted") steps.push({ label: "Stopped before it finished" })
  const title = {
    running: titles.running,
    done: titles.done,
    failed: `${titles.running} failed`,
    interrupted: `${titles.running} interrupted`,
  }[state]
  return {
    title,
    runningTitle: titles.running,
    icon: titles.icon,
    steps,
    running: state === "running",
    tone: state === "failed" ? "error" : "default",
  }
}

export function taskRevealed(task: TaskListTask): number {
  return task.steps.length + 1
}

export function webSearchRevealed(steps: readonly WebSearchStep[]): number {
  return steps.reduce((total, step) => total + (step.sources !== undefined && step.sources.length > 0 ? 2 : 1), 0)
}

export type StackPart = Extract<PartDto, { type: "tool" | "reasoning" }>
export type PartGroup = { type: "part"; index: number; part: PartDto } | { type: "stack"; index: number; parts: StackPart[] }

function isStackPart(part: PartDto): part is StackPart {
  return part.type === "tool" || part.type === "reasoning"
}

function closeRun(run: StackPart[], index: number): PartGroup[] {
  const [first] = run
  if (first === undefined) return []
  return run.length === 1 ? [{ type: "part", index, part: first }] : [{ type: "stack", index, parts: run }]
}

export function groupParts(parts: readonly PartDto[]): PartGroup[] {
  const groups: PartGroup[] = []
  let run: StackPart[] = []
  let runStart = 0
  parts.forEach((part, index) => {
    if (isStackPart(part)) {
      if (run.length === 0) runStart = index
      run.push(part)
      return
    }
    groups.push(...closeRun(run, runStart), { type: "part", index, part })
    run = []
  })
  groups.push(...closeRun(run, runStart))
  return groups
}

export function runningTitle(action: ActionDto): string {
  switch (webToolKind(action)) {
    case "search":
      return "Searching the web"
    case "fetch":
      return "Fetching a page"
    case null:
      return taskTitles(action).running
  }
}

export type StackSummary = { label: string; running: boolean; failed: number }

export function stackSummary(parts: readonly StackPart[], live: boolean): StackSummary {
  const tools = parts.flatMap((part) => (part.type === "tool" ? [part] : []))
  const failed = tools.filter((part) => toolState(part.outcome, false) === "failed").length
  const active = live ? parts.at(-1) : undefined
  const settled = tools.filter((part) => part.outcome !== null).length
  const progress = tools.length === 0 ? "" : ` · ${String(settled)}/${String(tools.length)}`
  if (active?.type === "reasoning") return { label: `Thinking${progress}`, running: true, failed }
  if (active?.type === "tool" && active.outcome === null) return { label: `${runningTitle(active.action)}${progress}`, running: true, failed }
  if (tools.length === 0) return { label: "Thought", running: false, failed }
  const count = plural(tools.length, "tool")
  return { label: parts.some((part) => part.type === "reasoning") ? `Thought · ${count}` : `Ran ${count}`, running: false, failed }
}
