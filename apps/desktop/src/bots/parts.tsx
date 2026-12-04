import { useLayoutEffect, useRef, useState } from "react"
import type { DynamicToolUIPart, UIMessage } from "ai"
import { ArtifactPanel, CodeBlock, Figure, Reasoning, Stack, ToolCall, type ToolCallStatus } from "rift-ds"
import * as v from "valibot"

import { Markdown } from "@/components/markdown"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"

import { BotApiErrorCard } from "./error-card"
import { splitAssistantErrorSuffix } from "./error-format"
import { actionSchema, outcomeSchema, type BotAction, type BotOutcome } from "./ipc"

type Part = UIMessage["parts"][number]
type ReasoningPart = Extract<Part, { type: "reasoning" }>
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

const DETAIL_MAX_HEIGHT = 176
const RUN_VISIBLE_ROWS = 5

function screenshotSource(data: string): string {
  return `data:image/png;base64,${data}`
}

function ArtifactView({ action }: { action: ArtifactAction }) {
  const language = action.kind === "html" ? "html" : action.kind === "code" ? (action.language ?? "") : "markdown"
  const lines = useHighlightedCode(action.content, language)
  return (
    <ArtifactPanel
      code={action.content}
      frameTitle={action.title}
      html={action.kind === "html" ? action.content : undefined}
      icon="draft"
      language={language}
      layout="inline"
      lines={lines}
      sandbox=""
      title={action.title}
    >
      {action.kind === "markdown" ? <Markdown size="sm">{action.content}</Markdown> : undefined}
    </ArtifactPanel>
  )
}

function ToolDetail({ title, value }: { title: string; value: string }) {
  return <CodeBlock code={value} collapsible filename={title} maxHeight={DETAIL_MAX_HEIGHT} />
}

function ReasoningToggle({ parts, running }: { parts: ReasoningPart[]; running: boolean }) {
  return (
    <Reasoning data-slot="reasoning" doneLabel="Reasoned" size="compact" streaming={running} thinkingLabel="Reasoning">
      {parts
        .filter((part) => part.text.trim() !== "")
        .map((part, index) => (
          <p key={`reasoning-${String(index)}`}>{part.text}</p>
        ))}
    </Reasoning>
  )
}

function toolStatus(part: DynamicToolUIPart, streaming: boolean): ToolCallStatus {
  const outcome = asOutcome(part)
  if (part.state === "output-error" || part.state === "output-denied" || outcome?.type === "failed") return "error"
  if (part.state === "output-available") return "success"
  return streaming ? "running" : "error"
}

const DATA_STATUS: Record<ToolCallStatus, string> = { pending: "pending", running: "running", success: "done", error: "error" }

function ToolRow({
  part,
  streaming,
  onToggle,
}: {
  part: DynamicToolUIPart
  streaming: boolean
  onToggle: (open: boolean, row: HTMLDivElement | null) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const action = asAction(part)
  const outcome = asOutcome(part)
  const status = toolStatus(part, streaming)
  const inputText = formatInput(action, part.input)
  const errorText =
    part.state === "output-error"
      ? part.errorText
      : part.state === "output-denied"
        ? "Tool call denied."
        : outcome?.type === "failed"
          ? outcome.reason
          : null
  const empty = inputText === null && errorText === null && outcome === null

  return (
    <ToolCall
      ref={rowRef}
      data-slot="tool-call"
      data-status={DATA_STATUS[status]}
      name={toolLabel(part, action)}
      status={status}
      summary={compactInputSummary(action, part.input) ?? undefined}
      onOpenChange={(open) => {
        onToggle(open, rowRef.current)
      }}
    >
      {empty ? null : (
        <Stack gap="200">
          {inputText === null ? null : <ToolDetail title="Input" value={inputText} />}
          {errorText === null ? null : <ToolDetail title="Error" value={errorText} />}
          {outcome?.type === "text" ? <ToolDetail title="Output" value={outcome.text} /> : null}
          {outcome?.type === "image" ? (
            <Figure caption="What the bot's screen showed">
              <img alt="What the bot's screen showed" src={screenshotSource(outcome.data)} />
            </Figure>
          ) : null}
        </Stack>
      )}
    </ToolCall>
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
    <Stack
      ref={viewportRef}
      className={overflowing ? "max-h-48 overflow-y-auto" : undefined}
      data-capped={overflowing ? "true" : "false"}
      data-slot="tool-run"
      gap="050"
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
    </Stack>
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
              <Stack key={`text-${String(index)}`} gap="200">
                {body.length > 0 ? <Markdown>{body}</Markdown> : null}
                {errorRaw !== null ? <BotApiErrorCard error={errorRaw} tone={tone} onRetry={retryHandler} /> : null}
              </Stack>
            )
          }
        }
      })}
    </>
  )
}
