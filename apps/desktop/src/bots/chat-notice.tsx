import { RiArchiveStackLine, RiCalendarScheduleLine, RiEraserLine, RiPauseCircleLine } from "@remixicon/react"
import { useState, type ReactNode } from "react"

import { ProgramIcon } from "@/sidebar/programs"
import { cx } from "@/utils/cx"

import { BotAvatar } from "./bot-avatar"
import { DEFAULT_AVATAR } from "./avatar-model"
import { compactionSummary, messageText, previewLine } from "./chat-model"
import type { MessageDto } from "./ipc"

function ExpandablePreview({ text, label }: { text: string; label: string }) {
  const [open, setOpen] = useState(false)
  if (text === "") return null
  return (
    <button
      aria-expanded={open}
      aria-label={open ? `Collapse ${label}` : `Expand ${label}`}
      className={cx(
        "max-w-full cursor-pointer rounded-md px-1 text-caption-1-regular text-text-tertiary outline-none transition-colors hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        open ? "whitespace-pre-wrap text-start break-words" : "truncate",
      )}
      data-notice-preview={open ? "open" : "closed"}
      type="button"
      onClick={() => {
        setOpen((current) => !current)
      }}
    >
      {open ? text : previewLine(text)}
    </button>
  )
}

function CenteredNotice({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md min-w-0 flex-col items-center gap-0.5 px-4 py-1 text-center" data-chat-notice={kind}>
      {children}
    </div>
  )
}

function NoticeHeadline({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <p className="flex max-w-full min-w-0 items-center justify-center gap-1.5 text-caption-1-medium text-text-secondary">
      {icon === undefined ? null : <span className="flex shrink-0 text-foreground-icon-tertiary">{icon}</span>}
      <span className="truncate">{children}</span>
    </p>
  )
}

export function PeerMessageNotice({ message }: { message: MessageDto }) {
  const name = message.peer?.name ?? "another agent"
  return (
    <CenteredNotice kind="bot-message">
      <BotAvatar avatar={message.peer?.avatar ?? DEFAULT_AVATAR} className="mb-0.5" size={26} />
      <p className="max-w-full truncate text-caption-1-medium text-text-secondary">Message from {name}</p>
      <ExpandablePreview label={`message from ${name}`} text={messageText(message)} />
    </CenteredNotice>
  )
}

function DividerHeadline({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-full items-center gap-3">
      <span aria-hidden className="h-px flex-1 bg-separator-border" />
      <NoticeHeadline icon={icon}>{children}</NoticeHeadline>
      <span aria-hidden className="h-px flex-1 bg-separator-border" />
    </div>
  )
}

export function CompactionNotice({ message }: { message: MessageDto }) {
  const { headline, summary } = compactionSummary(messageText(message))
  return (
    <CenteredNotice kind="compaction">
      <DividerHeadline icon={<RiArchiveStackLine size={12} />}>{headline}</DividerHeadline>
      <ExpandablePreview label="compaction summary" text={summary} />
    </CenteredNotice>
  )
}

export function ClearNotice() {
  return (
    <CenteredNotice kind="clear">
      <DividerHeadline icon={<RiEraserLine size={12} />}>Session cleared</DividerHeadline>
    </CenteredNotice>
  )
}

export function AgentReportNotice({ message }: { message: MessageDto }) {
  const name = message.agent?.name ?? "An agent"
  return (
    <CenteredNotice kind="agent-report">
      <NoticeHeadline icon={<ProgramIcon program={message.agent?.program ?? null} size={12} />}>{name} sent a message</NoticeHeadline>
      <ExpandablePreview label={`message from ${name}`} text={messageText(message)} />
    </CenteredNotice>
  )
}

export function ScheduledTaskNotice({ message }: { message: MessageDto }) {
  const name = message.agent?.name ?? "Scheduled task"
  return (
    <CenteredNotice kind="scheduled-task">
      <NoticeHeadline icon={<RiCalendarScheduleLine size={12} />}>{name} ran</NoticeHeadline>
      <ExpandablePreview label={`${name} prompt`} text={messageText(message)} />
    </CenteredNotice>
  )
}

export function GroupNotice({ message }: { message: MessageDto }) {
  return (
    <CenteredNotice kind="notice">
      <p className="flex max-w-full items-start justify-center gap-1.5 text-caption-1-medium text-text-secondary">
        <RiPauseCircleLine aria-hidden className="mt-0.5 shrink-0 text-foreground-icon-tertiary" size={12} />
        <span>{messageText(message)}</span>
      </p>
    </CenteredNotice>
  )
}

export function ChatEventNotice({ message }: { message: MessageDto }) {
  switch (message.kind) {
    case "notice":
      return <GroupNotice message={message} />
    case "bot-message":
      return <PeerMessageNotice message={message} />
    case "compaction":
      return <CompactionNotice message={message} />
    case "clear":
      return <ClearNotice />
    case "scheduled-task":
      return <ScheduledTaskNotice message={message} />
    case "agent-report":
    case undefined:
      return <AgentReportNotice message={message} />
  }
}
