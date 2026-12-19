import { RiCheckLine, RiFileCopyLine, RiPencilLine } from "@remixicon/react"
import { useEffect, useState, type KeyboardEvent } from "react"

import { ActionButton } from "@/components/application/agent-chat/agent-chat-message"
import { Button } from "@/components/base/buttons/button"

import { AgentMentionInput, useAgentSuggestions } from "./agent-mention-input"
import { mentionLabels } from "./agent-mentions"
import { MessageActions, ReplyButton } from "./chat-bubble"
import { hasMedia, messageText } from "./chat-model"
import { PartView, UserParts } from "./chat-parts"
import { DesignReviewCard } from "./design-review-card"
import { parseReviewMessage } from "./design-review-message"
import type { MessageDto } from "./ipc"
import type { Owner } from "./tool-row"

const COPIED_MS = 1600

export function useCopied(text: string): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => {
      setCopied(false)
    }, COPIED_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [copied])
  return {
    copied,
    copy: () => {
      navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopied(true)
        })
        .catch(() => undefined)
    },
  }
}

function UserActions({ text, editable, onEdit, onReply }: { text: string; editable: boolean; onEdit: () => void; onReply: (() => void) | undefined }) {
  const { copied, copy } = useCopied(text)
  return (
    <MessageActions>
      {onReply === undefined ? null : <ReplyButton onReply={onReply} />}
      {text === "" ? null : (
        <ActionButton label={copied ? "Copied" : "Copy message"} onClick={copy}>
          {copied ? <RiCheckLine aria-hidden className="size-4" /> : <RiFileCopyLine aria-hidden className="size-4" />}
        </ActionButton>
      )}
      <ActionButton disabled={!editable} label="Edit message" onClick={onEdit}>
        <RiPencilLine aria-hidden className="size-4" />
      </ActionButton>
    </MessageActions>
  )
}

function MessageEditor({
  owner,
  message,
  hasLater,
  onSave,
  onCancel,
}: {
  owner: Owner
  message: MessageDto
  hasLater: boolean
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(messageText(message))
  const suggestions = useAgentSuggestions(owner.place, owner.bot)
  const media = message.parts.filter((part) => part.type !== "text")
  const savable = value.trim() !== "" || hasMedia(message)
  const save = () => {
    if (savable) onSave(value.trim())
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    onCancel()
  }
  return (
    <div
      className="flex w-full max-w-full min-w-0 flex-col gap-2 rounded-2xl border border-border-default bg-background-primary-default p-3 shadow-card focus-within:border-border-focus-ring"
      data-message-editor=""
    >
      {media.length === 0 ? null : (
        <div className="flex max-w-full min-w-0 flex-wrap gap-2">
          {media.map((part, index) => (
            <PartView key={`${part.type}-${String(index)}`} live={false} owner={owner} part={part} />
          ))}
        </div>
      )}
      <AgentMentionInput
        autoFocus
        ariaLabel="Edit message"
        className="max-h-72 min-h-6 [overflow-wrap:anywhere]"
        place={owner.place}
        suggestions={suggestions}
        value={value}
        onKeyDown={onKeyDown}
        onSubmit={save}
        onValueChange={setValue}
      />
      {hasLater ? <p className="text-caption-1-regular text-text-tertiary">Saving rewinds the chat to this message.</p> : null}
      <div className="flex justify-end gap-2">
        <Button size="small" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button data-message-save="" disabled={!savable} size="small" variant="primary" onClick={save}>
          Save
        </Button>
      </div>
    </div>
  )
}

export function UserMessage({
  owner,
  message,
  hasLater,
  editing,
  editable,
  offline,
  onEdit,
  onCancel,
  onSave,
  onReply,
}: {
  owner: Owner
  message: MessageDto
  hasLater: boolean
  editing: boolean
  editable: boolean
  offline: boolean
  onEdit: () => void
  onCancel: () => void
  onSave: (text: string) => void
  onReply?: () => void
}) {
  if (editing) return <MessageEditor hasLater={hasLater} message={message} owner={owner} onCancel={onCancel} onSave={onSave} />
  const review = message.kind === undefined && message.parts.every((part) => part.type === "text" || part.type === "image") ? parseReviewMessage(messageText(message)) : null
  if (review !== null) {
    return (
      <DesignReviewCard owner={owner} parts={message.parts} review={review} sentAtMs={message.sentAtMs}>
        <UserActions editable={false} text={messageText(message)} onEdit={onEdit} onReply={onReply} />
      </DesignReviewCard>
    )
  }
  return (
    <UserParts owner={owner} parts={message.parts} sentAtMs={message.sentAtMs}>
      <UserActions editable={editable && (message.id ?? 0) > 0 && !offline} text={mentionLabels(messageText(message))} onEdit={onEdit} onReply={onReply} />
    </UserParts>
  )
}
