import { createStore } from "@/lib/store"

import { mentionLabels } from "./agent-mentions"
import { messageText, persistedId, previewLine } from "./chat-model"
import type { MessageDto, ReplyTarget } from "./ipc"

const EXCERPT_CHARS = 160
const COMPOSER_INPUT = '[data-chat-composer] [contenteditable="true"], [data-slot="mobile-composer"] [contenteditable="true"], [data-chat-composer] textarea, [data-slot="mobile-composer"] textarea'

const replyTargetsStore = createStore<ReadonlyMap<string, ReplyTarget>>(new Map())

export function useReplyTarget(key: string): ReplyTarget | undefined {
  return replyTargetsStore.use((current) => current.get(key))
}

export function getReplyTarget(key: string): ReplyTarget | undefined {
  return replyTargetsStore.get().get(key)
}

export function setReplyTarget(key: string, target: ReplyTarget | undefined): void {
  const next = new Map(replyTargetsStore.get())
  if (target === undefined) next.delete(key)
  else next.set(key, target)
  replyTargetsStore.set(next)
}

export function focusComposer(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(COMPOSER_INPUT)?.focus()
  })
}

export function startReply(key: string, target: ReplyTarget | null): void {
  if (target === null) return
  setReplyTarget(key, target)
  focusComposer()
}

function excerptOf(message: MessageDto): string {
  const text = previewLine(mentionLabels(messageText(message)))
  const chars = Array.from(text)
  if (chars.length > EXCERPT_CHARS) return `${chars.slice(0, EXCERPT_CHARS).join("")}...`
  if (text !== "") return text
  const media = message.parts.find((part) => part.type === "image" || part.type === "video" || part.type === "file")
  return media === undefined ? "" : (media.name ?? media.type)
}

export function replyTargetOf(message: MessageDto, author: string, bot?: number): ReplyTarget | null {
  const messageId = persistedId(message)
  const excerpt = excerptOf(message)
  if (messageId <= 0 || excerpt === "") return null
  return { messageId, author, excerpt, ...(bot === undefined ? {} : { bot }) }
}
