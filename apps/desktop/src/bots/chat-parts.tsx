import { RiFileTextLine, RiPlayLine } from "@remixicon/react"
import { lazy, Suspense, useCallback, useState, type ReactNode } from "react"

import { StreamedText } from "@/components/application/agent-chat/agent-chat-message"
import { MarkdownMentionContext } from "@/components/application/agent-chat/markdown-block"
import { formatAttachmentSize } from "@/components/ai-elements/prompt-attachments"
import { cx } from "@/utils/cx"

import { MentionChip, MentionText } from "./agent-mention-input"
import { AUTO_LOAD_BYTES } from "./attachment-transfer"
import { useMediaUrl } from "./attachment-url"
import { BubbleTime, INCOMING_BUBBLE, MessageActions, OUTGOING_BUBBLE, QuotedReply, ReplyButton } from "./chat-bubble"
import { GenerativeUiFallback } from "./generative-ui-fallback"
import type { PartDto } from "./ipc"
import { ReasoningBlock } from "./reasoning-block"
import { ToolRow, type Owner } from "./tool-row"
import { ToolStack } from "./tool-stack"
import { groupParts, type PartGroup } from "./tool-parts"

const GenerativeUi = lazy(() => import("./generative-ui").then((module) => ({ default: module.GenerativeUi })))
const ImageGenerationFrame = lazy(() => import("./image-generation-frame").then((module) => ({ default: module.ImageGenerationFrame })))

function AttachmentChip({ name, mimeType, size }: { name: string | undefined; mimeType: string; size: number }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-separator-border bg-background-primary-default px-2 py-1 text-caption-1-medium text-text-secondary" data-part="file">
      <RiFileTextLine aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate text-text-primary">{name ?? mimeType}</span>
      {size > 0 ? <span className="shrink-0 text-text-tertiary">{formatAttachmentSize(size)}</span> : null}
    </span>
  )
}

function StoredImage({ owner, part, attachmentId }: { owner: Owner; part: Extract<PartDto, { type: "image" }>; attachmentId: string }) {
  const { url } = useMediaUrl(owner.place, owner.bot, { type: "attachment", id: attachmentId, mimeType: part.mimeType, size: part.size ?? 0 })
  if (url === null) return <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size ?? 0} />
  return <img alt={part.name ?? "Image"} className="max-h-72 max-w-full rounded-xl object-contain" data-part="image" src={url} />
}

function StoredVideo({ owner, part }: { owner: Owner; part: Extract<PartDto, { type: "video" }> }) {
  const [requested, setRequested] = useState(part.size <= AUTO_LOAD_BYTES)
  const { url } = useMediaUrl(owner.place, owner.bot, requested ? { type: "attachment", id: part.attachmentId, mimeType: part.mimeType, size: part.size } : undefined)
  if (!requested) {
    return (
      <button
        className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-separator-border bg-background-primary-default px-2 py-1 text-caption-1-medium text-text-secondary hover:bg-background-primary-hover"
        data-part="video-load"
        type="button"
        onClick={() => {
          setRequested(true)
        }}
      >
        <RiPlayLine aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate text-text-primary">{part.name ?? "Video"}</span>
        <span className="shrink-0 text-text-tertiary">Load video · {formatAttachmentSize(part.size)}</span>
      </button>
    )
  }
  if (url === null) return <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} />
  return <video aria-label={part.name ?? "Video"} className="max-h-72 w-full rounded-xl bg-background-tertiary-default" controls data-part="video" playsInline preload="metadata" src={url} />
}

export function PartView({ fit = false, owner, part, live }: { fit?: boolean; owner: Owner; part: PartDto; live: boolean }) {
  switch (part.type) {
    case "text":
      return <StreamedText animate={live} text={part.text} />
    case "reasoning":
      return <ReasoningBlock live={live} text={part.text} />
    case "tool":
      return <ToolRow live={live} owner={owner} part={part} />
    case "image":
      return part.attachmentId === undefined ? (
        <img alt={part.name ?? "Image"} className="max-h-72 max-w-full rounded-xl object-contain" data-part="image" src={`data:${part.mimeType};base64,${part.data}`} />
      ) : (
        <StoredImage attachmentId={part.attachmentId} owner={owner} part={part} />
      )
    case "video":
      return part.attachmentId === "" ? <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} /> : <StoredVideo owner={owner} part={part} />
    case "file":
      return <AttachmentChip mimeType={part.mimeType} name={part.name} size={part.size} />
    case "ui":
      return (
        <Suspense fallback={<GenerativeUiFallback kind={part.component.kind} />}>
          <GenerativeUi bot={owner.bot} component={part.component} place={owner.place} />
        </Suspense>
      )
    case "generation":
      return (
        <Suspense fallback={<div aria-hidden className="aspect-[4/5] w-[min(100%,288px)] rounded-2xl bg-background-secondary-default" data-part="generation" />}>
          <ImageGenerationFrame generation={part.generation} owner={owner} />
        </Suspense>
      )
    case "reply":
      return <QuotedReply fit={fit} place={owner.place} reply={part} />
  }
}

function stackKey(owner: Owner, messageKey: string, group: Extract<PartGroup, { type: "stack" }>): string {
  const first = group.parts.find((part) => part.type === "tool")
  const prefix = `${owner.place}:${String(owner.bot)}`
  return first === undefined ? `${prefix}:${messageKey}:${String(group.index)}` : `${prefix}:stack:${String(first.call)}`
}

const WIDE_PARTS: ReadonlySet<PartDto["type"]> = new Set(["ui", "generation", "video"])

export function AssistantParts({
  owner,
  parts,
  live,
  messageKey,
  sentAtMs,
  header,
  avatar,
  onReply,
  bubble = false,
}: {
  owner: Owner
  parts: readonly PartDto[]
  live: boolean
  messageKey: string
  sentAtMs?: number
  header?: ReactNode
  avatar?: ReactNode
  onReply?: () => void
  bubble?: boolean
}) {
  const mention = useCallback(
    (target: string, label: string, kind?: "group") => <MentionChip mention={kind === undefined ? { label, target } : { label, target, kind }} place={owner.place} />,
    [owner.place],
  )
  const wide = parts.some((part) => WIDE_PARTS.has(part.type))
  const body = groupParts(parts).map((group) =>
    group.type === "stack" ? (
      <ToolStack
        key={`stack-${String(group.index)}`}
        live={live && group.index + group.parts.length === parts.length}
        owner={owner}
        parts={group.parts}
        stackKey={stackKey(owner, messageKey, group)}
      />
    ) : (
      <PartView key={`${group.part.type}-${String(group.index)}`} live={live && group.index === parts.length - 1} owner={owner} part={group.part} />
    ),
  )
  const actions =
    onReply === undefined ? null : (
      <MessageActions>
        <ReplyButton onReply={onReply} />
      </MessageActions>
    )
  if (!bubble) {
    return (
      <MarkdownMentionContext value={mention}>
        <div className="group/message flex max-w-full min-w-0 flex-col gap-1" data-message="assistant">
          <div className="flex max-w-full min-w-0 flex-col gap-3 overflow-x-hidden px-1">
            {header}
            {body}
          </div>
          {actions}
        </div>
      </MarkdownMentionContext>
    )
  }
  return (
    <MarkdownMentionContext value={mention}>
      <div className="group/message flex w-full min-w-0 items-start gap-2" data-message="assistant">
        {avatar}
        <div className={cx("flex min-w-0 flex-col gap-1", wide ? "w-full max-w-full" : "max-w-[85%]")}>
          <div className={cx(INCOMING_BUBBLE, "flex flex-col gap-2 overflow-x-hidden")} data-bubble="assistant">
            {header}
            <div className="flex max-w-full min-w-0 flex-col gap-3">{body}</div>
            <BubbleTime reserve={live} sentAtMs={sentAtMs} />
          </div>
          {actions}
        </div>
      </div>
    </MarkdownMentionContext>
  )
}

export function UserParts({
  owner,
  parts,
  sentAtMs,
  bubble = false,
  children,
}: {
  owner: Owner
  parts: readonly PartDto[]
  sentAtMs?: number
  bubble?: boolean
  children?: ReactNode
}) {
  const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  const reply = parts.find((part) => part.type === "reply")
  const media = parts.filter((part) => part.type !== "text" && part.type !== "reply")
  const quote = reply === undefined ? null : <PartView fit={!bubble} live={false} owner={owner} part={reply} />
  const mediaRow =
    media.length === 0 ? null : (
      <div className={cx("flex max-w-full min-w-0 flex-wrap gap-2", !bubble && "justify-end")}>
        {media.map((part, index) => (
          <PartView key={`${part.type}-${String(index)}`} live={false} owner={owner} part={part} />
        ))}
      </div>
    )
  const mentionText = <MentionText place={owner.place} text={text} />
  if (!bubble) {
    return (
      <div className="group/message ms-auto flex max-w-[80%] min-w-0 flex-col items-end gap-2" data-message="user">
        {quote}
        {mediaRow}
        {text === "" ? null : (
          <p className="w-fit max-w-full rounded-2xl bg-background-primary-default px-3 py-[11px] text-start text-body-regular whitespace-pre-wrap text-text-primary shadow-card [overflow-wrap:anywhere]">
            {mentionText}
          </p>
        )}
        {children}
      </div>
    )
  }
  return (
    <div className="group/message ms-auto flex max-w-[80%] min-w-0 flex-col items-end gap-1" data-message="user">
      <div className={cx(OUTGOING_BUBBLE, "flex max-w-full flex-col gap-2")} data-bubble="user">
        {quote}
        {mediaRow}
        {text === "" ? null : <p className="w-fit max-w-full text-start text-body-regular whitespace-pre-wrap text-text-primary [overflow-wrap:anywhere]">{mentionText}</p>}
        <BubbleTime sentAtMs={sentAtMs} />
      </div>
      {children}
    </div>
  )
}
