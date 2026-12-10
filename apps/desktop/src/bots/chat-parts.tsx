import {
  RiArrowRightSLine,
  RiBrainLine,
  RiCheckLine,
  RiCloseCircleLine,
  RiFileTextLine,
  RiToolsLine,
} from "@remixicon/react"
import { useState, type CSSProperties } from "react"

import { StreamedText } from "@/components/application/agent-chat/agent-chat-message"
import { formatAttachmentSize } from "@/components/ai-elements/prompt-attachments"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { useMediaUrl } from "./attachment-url"
import { ComposableUi } from "./composable-ui"
import type { ActionDto, OutcomeDto, PartDto } from "./ipc"

type Owner = { place: PlaceId; bot: number }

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
      return action.summary
    case "web_search":
      return action.query
    case "create_agent":
      return [action.program, ...action.args].join(" ") + (action.prompt === null ? "" : `\n\n${action.prompt}`)
    case "tool_call":
      return action.input
  }
}

type ToolState = "running" | "done" | "failed" | "interrupted"

function toolState(outcome: OutcomeDto | null, live: boolean): ToolState {
  if (outcome === null) return live ? "running" : "interrupted"
  return outcome.type === "failed" ? "failed" : "done"
}

function ToolStatusIcon({ state }: { state: ToolState }) {
  if (state === "running") return <SpinnerGlyph className="text-foreground-icon-secondary" size="xs" />
  if (state === "done") return <RiCheckLine aria-hidden className="size-3.5 text-state-success-text" />
  if (state === "failed") return <RiCloseCircleLine aria-hidden className="size-3.5 text-text-destructive" />
  return <RiToolsLine aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
}

function OutcomeBody({ outcome }: { outcome: OutcomeDto }) {
  if (outcome.type === "image") {
    return <img alt="Tool result" className="max-h-80 w-full rounded-lg object-contain" src={`data:image/png;base64,${outcome.data}`} />
  }
  return (
    <pre className={cx("max-h-80 overflow-auto font-mono text-caption-1-regular whitespace-pre-wrap [overflow-wrap:anywhere]", outcome.type === "failed" ? "text-text-destructive" : "text-text-secondary")}>
      {outcome.type === "failed" ? outcome.reason : outcome.text}
    </pre>
  )
}

export function ToolRow({ part, live }: { part: Extract<PartDto, { type: "tool" }>; live: boolean }) {
  const [open, setOpen] = useState(false)
  const state = toolState(part.outcome, live)
  const input = toolInput(part.action)
  const expandable = input !== "" || part.outcome !== null
  return (
    <div className="flex max-w-full min-w-0 flex-col overflow-hidden rounded-xl border border-separator-border bg-background-primary-default" data-tool={part.action.name} data-tool-state={state}>
      <button
        aria-expanded={expandable ? open : undefined}
        className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default"
        disabled={!expandable}
        type="button"
        onClick={() => {
          setOpen((current) => !current)
        }}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <ToolStatusIcon state={state} />
        </span>
        <span className="max-w-[55%] shrink-0 truncate text-body-2-medium text-text-primary">{toolTitle(part.action)}</span>
        <span className="min-w-0 flex-1 truncate text-caption-1-regular text-text-tertiary">{input}</span>
        {expandable ? (
          <RiArrowRightSLine aria-hidden className={cx("size-4 shrink-0 text-foreground-icon-tertiary transition-transform", open && "rotate-90")} />
        ) : null}
      </button>
      {open ? (
        <div className="flex min-w-0 flex-col gap-2 border-t border-separator-border px-2.5 py-2">
          {input === "" ? null : (
            <pre className="max-h-60 overflow-auto font-mono text-caption-1-regular whitespace-pre-wrap text-text-primary [overflow-wrap:anywhere]">{input}</pre>
          )}
          {part.outcome === null ? null : <OutcomeBody outcome={part.outcome} />}
        </div>
      ) : null}
    </div>
  )
}

const THINKING_TONE: CSSProperties & { "--bui-agent-thinking-tone": string } = { "--bui-agent-thinking-tone": "var(--color-text-tertiary)" }

export function ReasoningBlock({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex max-w-full min-w-0 flex-col" data-part="reasoning">
      <button
        aria-expanded={open}
        className="flex w-fit items-center gap-1.5 rounded-md text-caption-1-medium text-text-tertiary outline-none transition-colors hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        type="button"
        onClick={() => {
          setOpen((current) => !current)
        }}
      >
        <RiBrainLine aria-hidden className="size-3.5" />
        <span className={cx(live && "bui-agent-thinking-label")} style={live ? THINKING_TONE : undefined}>
          {live ? "Thinking" : "Thought"}
        </span>
        <RiArrowRightSLine aria-hidden className={cx("size-3.5 transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <p className="mt-1 border-s-2 border-separator-border ps-3 whitespace-pre-wrap text-body-2-regular text-text-secondary [overflow-wrap:anywhere]">{text}</p>
      ) : null}
    </div>
  )
}

function AttachmentChip({ name, mimeType, size }: { name: string | undefined; mimeType: string; size: number }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-separator-border bg-background-primary-default px-2 py-1 text-caption-1-medium text-text-secondary" data-part="file">
      <RiFileTextLine aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate text-text-primary">{name ?? mimeType}</span>
      {size > 0 ? <span className="shrink-0 text-text-tertiary">{formatAttachmentSize(size)}</span> : null}
    </span>
  )
}

function StoredVideo({ owner, part }: { owner: Owner; part: Extract<PartDto, { type: "video" }> }) {
  const { url } = useMediaUrl(owner.place, owner.bot, { type: "attachment", id: part.attachmentId, mimeType: part.mimeType, size: part.size })
  if (url === null) return <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} />
  return <video aria-label={part.name ?? "Video"} className="max-h-72 w-full rounded-xl bg-background-tertiary-default" controls data-part="video" playsInline preload="metadata" src={url} />
}

export function PartView({ owner, part, live }: { owner: Owner; part: PartDto; live: boolean }) {
  switch (part.type) {
    case "text":
      return <StreamedText text={part.text} />
    case "reasoning":
      return <ReasoningBlock live={live} text={part.text} />
    case "tool":
      return <ToolRow live={live} part={part} />
    case "image":
      return <img alt={part.name ?? "Image"} className="max-h-72 max-w-full rounded-xl object-contain" data-part="image" src={`data:${part.mimeType};base64,${part.data}`} />
    case "video":
      return part.attachmentId === "" ? <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} /> : <StoredVideo owner={owner} part={part} />
    case "file":
      return <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} />
    case "ui":
      return <ComposableUi bot={owner.bot} component={part.component} place={owner.place} />
  }
}

export function AssistantParts({ owner, parts, live }: { owner: Owner; parts: readonly PartDto[]; live: boolean }) {
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-3 overflow-x-hidden px-1" data-message="assistant">
      {parts.map((part, index) => (
        <PartView key={`${part.type}-${String(index)}`} live={live && index === parts.length - 1} owner={owner} part={part} />
      ))}
    </div>
  )
}

export function UserParts({ owner, parts }: { owner: Owner; parts: readonly PartDto[] }) {
  const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  const media = parts.filter((part) => part.type !== "text")
  return (
    <div className="ms-auto flex max-w-[80%] min-w-0 flex-col items-end gap-2" data-message="user">
      {media.length === 0 ? null : (
        <div className="flex max-w-full min-w-0 flex-wrap justify-end gap-2">
          {media.map((part, index) => (
            <PartView key={`${part.type}-${String(index)}`} live={false} owner={owner} part={part} />
          ))}
        </div>
      )}
      {text === "" ? null : (
        <p className="w-fit max-w-full rounded-2xl bg-background-primary-default px-3 py-[11px] text-start text-body-regular whitespace-pre-wrap text-text-primary shadow-card [overflow-wrap:anywhere]">{text}</p>
      )}
    </div>
  )
}
