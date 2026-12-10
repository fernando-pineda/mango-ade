import { RiArrowRightSLine, RiBrainLine, RiFileTextLine } from "@remixicon/react"
import { useState, type CSSProperties } from "react"

import { StreamedText } from "@/components/application/agent-chat/agent-chat-message"
import { formatAttachmentSize } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { useMediaUrl } from "./attachment-url"
import { ComposableUi } from "./composable-ui"
import type { PartDto } from "./ipc"
import { ToolRow } from "./tool-row"

type Owner = { place: PlaceId; bot: number }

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
      return <ToolRow live={live} owner={owner} part={part} />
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
