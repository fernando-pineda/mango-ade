import type { FileUIPart } from "ai"

import { isSupportedBotImageMime, isSupportedBotVideoMime } from "@/components/ai-elements/prompt-attachments"

import type { ChunkDto, GenerationDto, MediaInput, MessageDto, Outgoing, PartDto } from "./ipc"

export const REMOVED_GENERATION = "removed from the gallery"

export function withGeneration(parts: readonly PartDto[], generation: GenerationDto): PartDto[] {
  const index = parts.findIndex((part) => part.type === "generation" && part.generation.id === generation.id)
  if (index < 0) return [...parts, { type: "generation", generation }]
  return parts.map((part, at) => (at === index ? { type: "generation", generation } : part))
}

export function updateGenerations(
  messages: readonly MessageDto[],
  id: number,
  change: (generation: GenerationDto) => GenerationDto,
): readonly MessageDto[] {
  const holds = (part: PartDto) => part.type === "generation" && part.generation.id === id
  if (!messages.some((message) => message.parts.some(holds))) return messages
  return messages.map((message) =>
    message.parts.some(holds)
      ? { ...message, parts: message.parts.map((part) => (part.type === "generation" && holds(part) ? { type: "generation" as const, generation: change(part.generation) } : part)) }
      : message,
  )
}

export function removedGeneration(generation: GenerationDto): GenerationDto {
  const next: GenerationDto = { ...generation, status: "failed", error: REMOVED_GENERATION }
  delete next.image
  delete next.feedback
  return next
}

export function withFeedback(generation: GenerationDto, feedback: GenerationDto["feedback"] | null): GenerationDto {
  const next = { ...generation }
  if (feedback === null || feedback === undefined) delete next.feedback
  else next.feedback = feedback
  return next
}

export function applyChunk(parts: readonly PartDto[], chunk: ChunkDto): PartDto[] {
  switch (chunk.type) {
    case "text":
    case "reasoning": {
      const last = parts.at(-1)
      if (last?.type === chunk.type) return [...parts.slice(0, -1), { type: chunk.type, text: last.text + chunk.delta }]
      return [...parts, { type: chunk.type, text: chunk.delta }]
    }
    case "tool-started":
      return [...parts, { type: "tool", call: chunk.call, action: chunk.action, outcome: null }]
    case "tool-ended":
      return parts.map((part) => (part.type === "tool" && part.call === chunk.call ? { ...part, outcome: chunk.outcome } : part))
    case "ui":
      return [...parts, { type: "ui", component: chunk.component }]
    case "generation":
      return withGeneration(parts, chunk.generation)
    case "finished":
    case "failed":
    case "disconnected":
      return [...parts]
  }
}

export function isLastChunk(chunk: ChunkDto): boolean {
  return chunk.type === "finished" || chunk.type === "failed" || chunk.type === "disconnected"
}

export function messageText(message: Pick<MessageDto, "parts">): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim()
}

export function previewLine(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function sameMessage(a: MessageDto, b: MessageDto): boolean {
  return a.sentAtMs === b.sentAtMs && a.kind === b.kind && a.role === b.role && messageText(a) === messageText(b)
}

export function appendMessage(messages: readonly MessageDto[], message: MessageDto): MessageDto[] {
  if (messages.some((existing) => sameMessage(existing, message))) return [...messages]
  return [...messages, message]
}

export function withNewerEvents(history: readonly MessageDto[], previous: readonly MessageDto[]): MessageDto[] {
  const latest = history.at(-1)?.sentAtMs ?? 0
  return previous
    .filter((message) => message.sentAtMs > latest)
    .reduce<MessageDto[]>((messages, message) => appendMessage(messages, message), [...history])
}

export function persistedId(message: Pick<MessageDto, "id">): number {
  return message.id ?? 0
}

export function rewindMessages(messages: readonly MessageDto[], fromId: number, keep?: MessageDto): MessageDto[] {
  return messages.filter((message) => message === keep || (persistedId(message) > 0 && persistedId(message) < fromId))
}

export function editedMessage(original: MessageDto, text: string, sentAtMs: number): MessageDto {
  const media = original.parts.filter((part) => part.type !== "text")
  return { role: "user", parts: text === "" ? media : [...media, { type: "text", text }], sentAtMs }
}

export function hasMedia(message: Pick<MessageDto, "parts">): boolean {
  return message.parts.some((part) => part.type !== "text")
}

export const KEPT_BEFORE_COMPACTION = 10

function isBoundary(message: Pick<MessageDto, "kind">): boolean {
  return message.kind === "compaction" || message.kind === "clear"
}

export function latestBoundaryIndex(messages: readonly Pick<MessageDto, "kind">[]): number {
  return messages.findLastIndex(isBoundary)
}

function keptBeforeCompaction(messages: readonly MessageDto[]): MessageDto[] {
  const clear = messages.findLastIndex((message) => message.kind === "clear")
  return messages.slice(clear + 1).slice(-KEPT_BEFORE_COMPACTION)
}

export function sinceLatestBoundary(messages: readonly MessageDto[]): MessageDto[] {
  const boundary = latestBoundaryIndex(messages)
  if (boundary < 0) return [...messages]
  if (messages[boundary]?.kind === "clear") return messages.slice(boundary)
  return [...keptBeforeCompaction(messages.slice(0, boundary)), ...messages.slice(boundary)]
}

export function withBoundary(messages: readonly MessageDto[], notice: MessageDto, pending?: MessageDto): MessageDto[] {
  if (messages.some((existing) => sameMessage(existing, notice))) return [...messages]
  const sending = pending !== undefined && messages.includes(pending) ? [pending] : []
  const kept = notice.kind === "clear" ? [] : keptBeforeCompaction(messages.filter((message) => message !== pending))
  return [...kept, notice, ...sending]
}

export const COMPACTION_HEADLINE =
  /^(Compacted \d+ messages? after inactivity|Fresh session after the Mango \S+ update|Fresh session|Conversation compacted)[.:]?\s*/

export function compactionSummary(text: string): { headline: string; summary: string } {
  const match = COMPACTION_HEADLINE.exec(text)
  if (match === null) return { headline: "Conversation compacted", summary: text.trim() }
  return { headline: match[1] ?? "Conversation compacted", summary: text.slice(match[0].length).trim() }
}

export const INTERNAL_KINDS: ReadonlySet<NonNullable<MessageDto["kind"]>> = new Set([
  "agent-report",
  "bot-message",
  "scheduled-task",
])

function base64Of(url: string): string {
  const marker = ";base64,"
  const index = url.indexOf(marker)
  return index >= 0 ? url.slice(index + marker.length) : url
}

export function outgoingFrom(text: string, files: readonly FileUIPart[]): Outgoing {
  const outgoing: Outgoing = { text, images: [], videos: [], files: [] }
  for (const file of files) {
    const input: MediaInput = {
      mimeType: file.mediaType,
      dataBase64: base64Of(file.url),
      ...(file.filename === undefined ? {} : { name: file.filename }),
    }
    if (isSupportedBotImageMime(file.mediaType)) outgoing.images.push(input)
    else if (isSupportedBotVideoMime(file.mediaType)) outgoing.videos.push(input)
    else outgoing.files.push(input)
  }
  return outgoing
}
