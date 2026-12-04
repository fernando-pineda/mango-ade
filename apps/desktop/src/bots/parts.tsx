import type { ReactNode } from "react"
import type { DynamicToolUIPart, UIMessage } from "ai"
import * as v from "valibot"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { CircleXIcon } from "@/components/animate-ui/icons/circle-x"
import { EyeIcon } from "@/components/animate-ui/icons/eye"
import { FileIcon } from "@/components/animate-ui/icons/file"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { HammerIcon } from "@/components/animate-ui/icons/hammer"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PhoneIcon } from "./call-icons"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Markdown } from "@/components/markdown"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"

import { CollapsibleText } from "./collapsible-text"
import { BotApiErrorCard } from "./error-card"
import { splitAssistantErrorSuffix } from "./error-format"
import { actionSchema, outcomeSchema, type BotAction, type BotOutcome } from "./ipc"

type Part = UIMessage["parts"][number]
type ReasoningPart = Extract<Part, { type: "reasoning" }>
type StepPart = ReasoningPart | DynamicToolUIPart
type ArtifactAction = Extract<BotAction, { name: "show_artifact" }>

function asAction(part: DynamicToolUIPart): BotAction | null {
  const input = typeof part.input === "object" && part.input !== null ? part.input : {}
  const parsed = v.safeParse(actionSchema, { ...input, name: part.toolName })
  return parsed.success ? parsed.output : null
}

function asOutcome(part: DynamicToolUIPart): BotOutcome | null {
  if (part.state !== "output-available") return null
  const parsed = v.safeParse(outcomeSchema, part.output)
  return parsed.success ? parsed.output : null
}

function toolTitle(action: BotAction): string {
  switch (action.name) {
    case "agents":
      return "List agents"
    case "create_agent":
      return `Create agent ${action.agent_name} (${action.program})`
    case "prompt_agent":
      return `Delegate to agent ${String(action.agent)}`
    case "read_agent":
      return `Read agent ${String(action.agent)}`
    case "wait_agent":
      return `Wait for agent ${String(action.agent)}`
    case "show_artifact":
      return action.title
    case "remember":
      return "Remember"
    case "forget":
      return `Forget fact ${String(action.number)}`
    case "browser_open":
      return `Open ${action.url}`
    case "screenshot":
      return "Screenshot"
    case "computer":
      return action.summary
    case "web_search":
      return `Search "${action.query}"`
    case "web_fetch":
      return `Fetch ${action.url}`
    case "tool_call":
      if (action.tool.startsWith("close_agent ")) {
        return `Close agent ${action.tool.slice("close_agent ".length)}`
      }
      return action.tool
    case "composio_list":
      return "List connected MCPs"
    case "composio_execute":
      return `${action.toolkit} · ${action.action}`
    case "call_user":
      return `Call you · ${action.reason}`
  }
}

function toolIcon(action: BotAction | null, status: "running" | "error" | undefined): ReactNode {
  if (status === "running") return <LoaderIcon animate loop size={14} />
  if (status === "error") return <CircleXIcon size={14} />
  switch (action?.name) {
    case "web_search":
      return <SearchIcon size={14} />
    case "web_fetch":
    case "browser_open":
      return <GlobeIcon size={14} />
    case "screenshot":
    case "computer":
      return <EyeIcon size={14} />
    case "agents":
    case "create_agent":
    case "prompt_agent":
    case "read_agent":
    case "wait_agent":
      return <TerminalIcon size={14} />
    case "remember":
    case "forget":
      return <SparklesIcon size={14} />
    case "show_artifact":
      return <FileIcon size={14} />
    case "composio_list":
    case "composio_execute":
      return <BlocksIcon size={14} />
    case "call_user":
      return <PhoneIcon size={14} />
    case "tool_call":
      if (action.tool.startsWith("close_agent ")) return <TerminalIcon size={14} />
      return <HammerIcon size={14} />
    default:
      return <HammerIcon size={14} />
  }
}

const summaryFieldsSchema = v.object({
  command: v.optional(v.string()),
  cmd: v.optional(v.string()),
  path: v.optional(v.string()),
  file: v.optional(v.string()),
  query: v.optional(v.string()),
  url: v.optional(v.string()),
  pattern: v.optional(v.string()),
})

function toolLabel(part: DynamicToolUIPart, action: BotAction | null): string {
  return action === null ? `Unknown tool ${part.toolName}` : toolTitle(action)
}

function formatInput(action: BotAction | null, input: DynamicToolUIPart["input"]): string | null {
  if (action?.name === "tool_call") {
    const raw = action.input.trim()
    if (raw.length === 0) return null
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  }
  if (input === undefined || input === null) return null
  if (typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 0) return null
  return JSON.stringify(input, null, 2)
}

function compactInputSummary(action: BotAction | null, input: DynamicToolUIPart["input"]): string | null {
  if (action?.name === "tool_call") {
    const raw = action.input.trim()
    if (raw.length === 0) return null
    try {
      const parsed = v.safeParse(summaryFieldsSchema, JSON.parse(raw))
      if (parsed.success) {
        const picked =
          parsed.output.command ??
          parsed.output.cmd ??
          parsed.output.path ??
          parsed.output.file ??
          parsed.output.query ??
          parsed.output.url ??
          parsed.output.pattern
        if (picked !== undefined && picked.trim().length > 0) return picked.replace(/\s+/g, " ").trim()
      }
    } catch {
      return raw.replace(/\s+/g, " ")
    }
    return raw.replace(/\s+/g, " ")
  }
  const formatted = formatInput(action, input)
  return formatted === null ? null : formatted.replace(/\s+/g, " ").trim()
}

function screenshotSource(data: string): string {
  return `data:image/png;base64,${data}`
}

function CodeArtifactContent({ code, language }: { code: string; language: string }) {
  const lines = useHighlightedCode(code, language)
  return (
    <CodeBlockContent className="max-h-[480px] scroll-fade-y" lineNumbers>
      {lines.map((line, index) => (
        <CodeBlockLine key={index}>{line}</CodeBlockLine>
      ))}
    </CodeBlockContent>
  )
}

function ArtifactView({ action }: { action: ArtifactAction }) {
  return (
    <CodeBlock className="bg-card">
      <CodeBlockHeader className="border-b pb-2.5">
        <CodeBlockTitle className="flex items-center gap-2">
          <FileIcon size={14} />
          <span className="truncate">{action.title}</span>
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={action.content} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {action.kind === "html" ? (
        <iframe className="h-[400px] w-full bg-white" sandbox="" srcDoc={action.content} title={action.title} />
      ) : action.kind === "code" ? (
        <CodeArtifactContent code={action.content} language={action.language ?? ""} />
      ) : (
        <div className="max-h-[480px] overflow-y-auto px-3 py-3 text-sm">
          <Markdown>{action.content}</Markdown>
        </div>
      )}
    </CodeBlock>
  )
}

function ToolDetailCodeBlock({
  title,
  value,
  variant = "default",
}: {
  title: string
  value: string
  variant?: "default" | "destructive"
}) {
  const destructive = variant === "destructive"
  return (
    <CodeBlock className={destructive ? undefined : "bg-card dark:bg-card"} size="sm" variant={variant}>
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CollapsibleText
        buttonContainerClassName="mx-2 mb-2"
        collapsedMaxHeightClass="max-h-44"
        fadeClassName={destructive ? "from-background" : "from-card"}
        text={value}
      >
        <CodeBlockContent wrap>{value}</CodeBlockContent>
      </CollapsibleText>
    </CodeBlock>
  )
}

function StepItem({ line, children }: { line: ReactNode; children: ReactNode }) {
  if (children === null) return line
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ReasoningRow({ text, running }: { text: string; running: boolean }) {
  return (
    <div className="min-w-0" data-slot="reasoning-step">
      <StepItem
        line={
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>
              {running ? <LoaderIcon animate loop size={14} /> : <SparklesIcon size={14} />}
            </TraceIcon>
            <TraceTitle>{running ? "Thinking" : "Reasoning"}</TraceTitle>
          </TraceLine>
        }
      >
        {text.length > 0 ? <p className="whitespace-pre-wrap">{text}</p> : null}
      </StepItem>
    </div>
  )
}

function toolStatusLabel(status: "running" | "error" | undefined): string {
  if (status === "running") return "Running"
  if (status === "error") return "Failed"
  return "Done"
}

function ToolRow({ part, streaming }: { part: DynamicToolUIPart; streaming: boolean }) {
  const action = asAction(part)
  const outcome = asOutcome(part)
  const failed = part.state === "output-error" || part.state === "output-denied" || outcome?.type === "failed"
  const done = part.state === "output-available" && !failed
  const status = failed ? "error" : done ? undefined : streaming ? "running" : "error"
  const title = toolLabel(part, action)
  const summary = compactInputSummary(action, part.input)
  const inputText = formatInput(action, part.input)
  const errorText =
    part.state === "output-error"
      ? part.errorText
      : part.state === "output-denied"
        ? "Tool call denied."
        : outcome?.type === "failed"
          ? outcome.reason
          : null
  const hasDetails = inputText !== null || errorText !== null || outcome !== null

  return (
    <div className="min-w-0" data-slot="tool-call" data-status={status ?? "done"}>
      <StepItem
        line={
          <TraceLine status={status}>
            <TraceIcon>{toolIcon(action, status)}</TraceIcon>
            <TraceTitle className="shrink-0">{title}</TraceTitle>
            {summary === null ? null : <TraceDescription className="min-w-0 shrink truncate">{summary}</TraceDescription>}
            <TraceDescription data-slot="tool-call-status">{toolStatusLabel(status)}</TraceDescription>
          </TraceLine>
        }
      >
        {hasDetails ? (
          <>
            {inputText === null ? null : <ToolDetailCodeBlock title="Input" value={inputText} />}
            {errorText === null ? null : <ToolDetailCodeBlock title="Error" value={errorText} variant="destructive" />}
            {outcome?.type === "text" ? <ToolDetailCodeBlock title="Output" value={outcome.text} /> : null}
            {outcome?.type === "image" ? (
              <img alt="What the bot's screen showed" className="max-h-96 max-w-full self-start rounded-md border" src={screenshotSource(outcome.data)} />
            ) : null}
          </>
        ) : null}
      </StepItem>
    </div>
  )
}

function StepRow({ part, streaming }: { part: StepPart; streaming: boolean }) {
  if (part.type === "reasoning") {
    return <ReasoningRow running={part.state === "streaming"} text={part.text} />
  }
  return <ToolRow part={part} streaming={streaming} />
}

type Segment =
  | { kind: "trace"; steps: StepPart[] }
  | { kind: "artifact"; action: ArtifactAction }
  | { kind: "text"; text: string; isLast: boolean }

function groupParts(parts: readonly Part[]): Segment[] {
  const segments: Segment[] = []
  let steps: StepPart[] = []
  const flush = () => {
    if (steps.length === 0) return
    segments.push({ kind: "trace", steps })
    steps = []
  }

  for (const [index, part] of parts.entries()) {
    if (part.type === "reasoning") {
      steps.push(part)
      continue
    }
    if (part.type === "dynamic-tool") {
      const action = asAction(part)
      const outcome = asOutcome(part)
      if (action?.name === "show_artifact" && outcome !== null && outcome.type !== "failed") {
        flush()
        segments.push({ kind: "artifact", action })
      } else {
        steps.push(part)
      }
      continue
    }
    if (part.type === "text") {
      flush()
      segments.push({ kind: "text", text: part.text, isLast: index === parts.length - 1 })
    }
  }

  flush()
  return segments
}

export function AssistantParts({
  parts,
  streaming,
  tone = "desktop",
  onRetryError,
}: {
  parts: readonly Part[]
  streaming: boolean
  tone?: "desktop" | "mobile"
  onRetryError?: () => void
}) {
  const segments = groupParts(parts)
  return (
    <>
      {segments.map((segment, index) => {
        switch (segment.kind) {
          case "trace":
            return (
              <Trace key={`trace-${String(index)}`}>
                {segment.steps.map((part, stepIndex) => (
                  <StepRow key={`step-${String(stepIndex)}`} part={part} streaming={streaming} />
                ))}
              </Trace>
            )
          case "artifact":
            return <ArtifactView key={`artifact-${String(index)}`} action={segment.action} />
          case "text": {
            const { body, errorRaw } = splitAssistantErrorSuffix(segment.text)
            const retryHandler = segment.isLast && !streaming ? onRetryError : undefined
            return (
              <div key={`text-${String(index)}`} className="min-w-0 space-y-2">
                {body.length > 0 ? (
                  <Markdown isAnimating={streaming && segment.isLast && errorRaw === null}>{body}</Markdown>
                ) : null}
                {errorRaw !== null ? (
                  <BotApiErrorCard error={errorRaw} tone={tone} onRetry={retryHandler} />
                ) : null}
              </div>
            )
          }
        }
      })}
    </>
  )
}
