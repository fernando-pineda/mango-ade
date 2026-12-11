import { RiCheckLine, RiFileCopyLine, RiPencilLine } from "@remixicon/react"
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"

import { ActionButton } from "@/components/application/agent-chat/agent-chat-message"
import { Button } from "@/components/base/buttons/button"

import { hasMedia, messageText } from "./chat-model"
import { PartView, UserParts } from "./chat-parts"
import type { MessageDto } from "./ipc"
import type { Owner } from "./tool-row"

const COPIED_MS = 1600

function useCopied(text: string): { copied: boolean; copy: () => void } {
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

function UserActions({ text, editable, onEdit }: { text: string; editable: boolean; onEdit: () => void }) {
  const { copied, copy } = useCopied(text)
  return (
    <div
      className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100"
      data-message-actions=""
    >
      {text === "" ? null : (
        <ActionButton label={copied ? "Copied" : "Copy message"} onClick={copy}>
          {copied ? <RiCheckLine aria-hidden className="size-4" /> : <RiFileCopyLine aria-hidden className="size-4" />}
        </ActionButton>
      )}
      <ActionButton disabled={!editable} label="Edit message" onClick={onEdit}>
        <RiPencilLine aria-hidden className="size-4" />
      </ActionButton>
    </div>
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
  const field = useRef<HTMLTextAreaElement>(null)
  const media = message.parts.filter((part) => part.type !== "text")
  const savable = value.trim() !== "" || hasMedia(message)
  useEffect(() => {
    const element = field.current
    if (element === null) return
    element.focus()
    element.setSelectionRange(element.value.length, element.value.length)
  }, [])
  useLayoutEffect(() => {
    const element = field.current
    if (element === null) return
    element.style.height = "auto"
    element.style.height = `${String(element.scrollHeight)}px`
  }, [value])
  const save = () => {
    if (savable) onSave(value.trim())
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      save()
    }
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
      <textarea
        ref={field}
        aria-label="Edit message"
        className="max-h-72 min-h-6 w-full resize-none bg-transparent text-body-regular text-text-primary outline-none [overflow-wrap:anywhere]"
        rows={1}
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
        }}
        onKeyDown={onKeyDown}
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
}) {
  if (editing) return <MessageEditor hasLater={hasLater} message={message} owner={owner} onCancel={onCancel} onSave={onSave} />
  return (
    <UserParts owner={owner} parts={message.parts}>
      <UserActions editable={editable && (message.id ?? 0) > 0 && !offline} text={messageText(message)} onEdit={onEdit} />
    </UserParts>
  )
}
