import { useLayoutEffect, useRef, useState } from "react"
import type { DynamicToolUIPart, UIMessage } from "ai"
import * as v from "valibot"

import { FileIcon } from "@/components/animate-ui/icons/file"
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
import { CollapsibleTrigger } from "@/components/ui/collapsible"
import { TraceCollapsible, TraceCollapsibleContent } from "@/components/ui/trace"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { cn } from "@/lib/utils"

import { CollapsibleText } from "./collapsible-text"
import { BotApiErrorCard } from "./error-card"
import { splitAssistantErrorSuffix } from "./error-format"
import { actionSchema, outcomeSchema, type BotAction, type BotOutcome } from "./ipc"

type Part = UIMessage["parts"][number]
type ReasoningPart = Extract<Part, { type: "reasoning" }>
type ToolStatus = "running" | "error" | undefined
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

const STEP_LINE_CLASS =
  "flex h-4 w-full min-w-0 items-center gap-1.5 overflow-hidden text-left font-mono text-[11px] leading-4 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"

const RUN_VISIBLE_ROWS = 5

function StatusDot({ status }: { status: ToolStatus }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "running" ? "animate-pulse bg-foreground motion-reduce:animate-none" : status === "error" ? "bg-destructive" : "bg-muted-foreground/40",
      )}
    />
  )
}

function ReasoningToggle({ parts, running }: { parts: ReasoningPart[]; running: boolean }) {
  return (
    <TraceCollapsible className="w-full" data-slot="reasoning">
      <CollapsibleTrigger className={cn(STEP_LINE_CLASS, "w-fit cursor-pointer")} data-slot="reasoning-trigger">
        <StatusDot status={running ? "running" : undefined} />
        <span>{running ? "Reasoning" : "Reasoned"}</span>
      </CollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2 whitespace-pre-wrap">
        {parts
          .filter((part) => part.text.trim() !== "")
          .map((part, index) => (
            <p key={`reasoning-${String(index)}`}>{part.text}</p>
          ))}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function toolStatus(part: DynamicToolUIPart, streaming: boolean): ToolStatus {
  const outcome = asOutcome(part)
  if (part.state === "output-error" || part.state === "output-denied" || outcome?.type === "failed") return "error"
  if (part.state === "output-available") return undefined
  return streaming ? "running" : "error"
}

function toolStatusLabel(status: ToolStatus): string {
  if (status === "running") return "Running"
  if (status === "error") return "Failed"
  return "Done"
}

function ToolRow({
  part,
  streaming,
  onToggle,
}: {
  part: DynamicToolUIPart
  streaming: boolean
  onToggle: (open: boolean, row: HTMLElement | null) => void
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const action = asAction(part)
  const outcome = asOutcome(part)
  const status = toolStatus(part, streaming)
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
  const line = (
    <>
      <StatusDot status={status} />
      <span className="max-w-[60%] shrink-0 truncate text-foreground/80">{toolLabel(part, action)}</span>
      {summary === null ? null : <span className="min-w-0 flex-1 truncate">{summary}</span>}
      <span className="sr-only" data-slot="tool-call-status">{toolStatusLabel(status)}</span>
    </>
  )
  const lineClass = cn(STEP_LINE_CLASS, status === "error" && "text-destructive hover:text-destructive")

  const empty = inputText === null && errorText === null && outcome === null

  return (
    <TraceCollapsible
      className="w-full"
      data-slot="tool-call"
      data-status={status ?? "done"}
      disabled={empty}
      onOpenChange={(open) => {
        onToggle(open, triggerRef.current)
      }}
    >
      <CollapsibleTrigger ref={triggerRef} className={cn(lineClass, !empty && "cursor-pointer")} data-slot="tool-call-trigger">
        {line}
      </CollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        {inputText === null ? null : <ToolDetailCodeBlock title="Input" value={inputText} />}
        {errorText === null ? null : <ToolDetailCodeBlock title="Error" value={errorText} variant="destructive" />}
        {outcome?.type === "text" ? <ToolDetailCodeBlock title="Output" value={outcome.text} /> : null}
        {outcome?.type === "image" ? (
          <img alt="What the bot's screen showed" className="max-h-96 max-w-full self-start rounded-md border" src={screenshotSource(outcome.data)} />
        ) : null}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ToolRun({ parts, streaming }: { parts: DynamicToolUIPart[]; streaming: boolean }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const toggledRef = useRef<HTMLElement | null>(null)
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set())
  const overflowing = openIds.size === 0 && parts.length > RUN_VISIBLE_ROWS

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport !== null && overflowing && followRef.current) viewport.scrollTop = viewport.scrollHeight
  }, [overflowing, parts.length])

  useLayoutEffect(() => {
    toggledRef.current?.scrollIntoView({ block: "nearest" })
    toggledRef.current = null
  }, [openIds])

  return (
    <div
      ref={viewportRef}
      className={cn("flex min-w-0 flex-col border-l pl-2", overflowing && "max-h-20 overflow-y-auto scroll-fade-y")}
      data-capped={overflowing ? "true" : "false"}
      data-slot="tool-run"
      onScroll={(event) => {
        const viewport = event.currentTarget
        followRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 4
      }}
    >
      {parts.map((part) => (
        <ToolRow
          key={part.toolCallId}
          part={part}
          streaming={streaming}
          onToggle={(open, row) => {
            toggledRef.current = row
            setOpenIds((previous) => {
              const next = new Set(previous)
              if (open) next.add(part.toolCallId)
              else next.delete(part.toolCallId)
              return next
            })
          }}
        />
      ))}
    </div>
  )
}

type Segment =
  | { kind: "tools"; parts: DynamicToolUIPart[] }
  | { kind: "artifact"; action: ArtifactAction }
  | { kind: "text"; text: string; isLast: boolean }

function groupParts(parts: readonly Part[]): Segment[] {
  const segments: Segment[] = []
  let run: DynamicToolUIPart[] = []
  const flush = () => {
    if (run.length === 0) return
    segments.push({ kind: "tools", parts: run })
    run = []
  }

  for (const [index, part] of parts.entries()) {
    if (part.type === "dynamic-tool") {
      const action = asAction(part)
      const outcome = asOutcome(part)
      if (action?.name === "show_artifact" && outcome !== null && outcome.type !== "failed") {
        flush()
        segments.push({ kind: "artifact", action })
      } else {
        run.push(part)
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
  const reasoning = parts.filter((part): part is ReasoningPart => part.type === "reasoning")
  return (
    <>
      {reasoning.length > 0 ? (
        <ReasoningToggle parts={reasoning} running={streaming && reasoning.some((part) => part.state === "streaming")} />
      ) : null}
      {segments.map((segment, index) => {
        switch (segment.kind) {
          case "tools":
            return <ToolRun key={`tools-${String(index)}`} parts={segment.parts} streaming={streaming} />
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
