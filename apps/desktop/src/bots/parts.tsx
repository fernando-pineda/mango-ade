import { useState, type ReactNode } from "react"
import type { DynamicToolUIPart, UIMessage } from "ai"
import * as v from "valibot"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { CircleCheckIcon } from "@/components/animate-ui/icons/circle-check"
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

function toolGroupKey(part: DynamicToolUIPart, action: BotAction | null): string | null {
  const outcome = asOutcome(part)
  if (part.state !== "output-available" || outcome?.type === "failed") return null
  return `${part.toolName}\0${toolLabel(part, action)}`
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

function ReasoningRow({ text, running }: { text: string; running: boolean }) {
  const [open, setOpen] = useState<boolean>()
  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>
            {running ? <LoaderIcon animate loop size={14} /> : <CircleCheckIcon size={14} />}
          </TraceIcon>
          <TraceTitle>{running ? "Thinking" : "Thought"}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CollapsibleText fadeClassName="from-background" text={text}>
          <span className="block whitespace-pre-wrap">{text}</span>
        </CollapsibleText>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ToolRow({
  part,
  streaming,
  showSummary = false,
}: {
  part: DynamicToolUIPart
  streaming: boolean
  showSummary?: boolean
}) {
  const action = asAction(part)
  const outcome = asOutcome(part)
  const failed = part.state === "output-error" || part.state === "output-denied" || outcome?.type === "failed"
  const done = part.state === "output-available" && !failed
  const status = failed ? "error" : done ? undefined : streaming ? "running" : "error"
  const title = toolLabel(part, action)
  const summary = showSummary ? compactInputSummary(action, part.input) : null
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

  const line = (
    <TraceLine status={status}>
      <TraceIcon>{toolIcon(action, status)}</TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      {summary === null ? null : <TraceDescription className="min-w-0 shrink truncate">{summary}</TraceDescription>}
    </TraceLine>
  )

  if (!hasDetails) return line

  return (
    <TraceCollapsible defaultOpen={outcome?.type === "image"}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        {inputText === null ? null : <ToolDetailCodeBlock title="Parameters" value={inputText} />}
        {errorText === null ? null : <ToolDetailCodeBlock title="Error" value={errorText} variant="destructive" />}
        {outcome?.type === "text" ? <ToolDetailCodeBlock title="Result" value={outcome.text} /> : null}
        {outcome?.type === "image" ? (
          <img alt="What the bot's screen showed" className="max-h-96 max-w-full self-start rounded-md border" src={screenshotSource(outcome.data)} />
        ) : null}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

export function ToolGroupRow({
  parts,
  streaming,
  defaultOpen = false,
}: {
  parts: readonly DynamicToolUIPart[]
  streaming: boolean
  defaultOpen?: boolean
}) {
  const first = parts[0]
  if (first === undefined) return null
  const action = asAction(first)
  const title = toolLabel(first, action)

  return (
    <TraceCollapsible defaultOpen={defaultOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>{toolIcon(action, undefined)}</TraceIcon>
          <TraceTitle>{title}</TraceTitle>
          <TraceDescription>{`×${String(parts.length)}`}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          {parts.map((part, index) => (
            <ToolRow key={`${part.toolCallId}-${String(index)}`} part={part} showSummary streaming={streaming} />
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

type TraceStep =
  | { kind: "single"; part: StepPart }
  | { kind: "tool-group"; parts: DynamicToolUIPart[] }

function groupTraceSteps(steps: readonly StepPart[]): TraceStep[] {
  const grouped: TraceStep[] = []
  let pending: { key: string; parts: DynamicToolUIPart[] } | null = null

  const flush = () => {
    if (pending === null) return
    const [first] = pending.parts
    if (pending.parts.length === 1 && first !== undefined) {
      grouped.push({ kind: "single", part: first })
    } else {
      grouped.push({ kind: "tool-group", parts: pending.parts })
    }
    pending = null
  }

  for (const step of steps) {
    if (step.type === "reasoning") {
      flush()
      grouped.push({ kind: "single", part: step })
      continue
    }
    const key = toolGroupKey(step, asAction(step))
    if (key === null) {
      flush()
      grouped.push({ kind: "single", part: step })
      continue
    }
    if (pending !== null && pending.key === key) {
      pending.parts.push(step)
    } else {
      flush()
      pending = { key, parts: [step] }
    }
  }

  flush()
  return grouped
}

function StepRow({ step, streaming }: { step: TraceStep; streaming: boolean }) {
  if (step.kind === "tool-group") {
    return <ToolGroupRow parts={step.parts} streaming={streaming} />
  }
  if (step.part.type === "reasoning") {
    return <ReasoningRow running={step.part.state === "streaming"} text={step.part.text} />
  }
  return <ToolRow part={step.part} streaming={streaming} />
}

type Segment =
  | { kind: "trace"; steps: TraceStep[] }
  | { kind: "artifact"; action: ArtifactAction }
  | { kind: "text"; text: string; isLast: boolean }

function groupParts(parts: readonly Part[]): Segment[] {
  const segments: Segment[] = []
  let steps: StepPart[] = []
  const flush = () => {
    if (steps.length === 0) return
    segments.push({ kind: "trace", steps: groupTraceSteps(steps) })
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
                {segment.steps.map((step, stepIndex) => (
                  <StepRow key={`step-${String(stepIndex)}`} step={step} streaming={streaming} />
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
                  <CollapsibleText fadeClassName="from-background" text={body}>
                    <Markdown isAnimating={streaming && segment.isLast && errorRaw === null}>
                      {body}
                    </Markdown>
                  </CollapsibleText>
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
