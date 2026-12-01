import type { DynamicToolUIPart, UIMessage, UIMessageChunk } from "ai"

import type { AgentOrigin, BotAction, BotChunk, BotEventKind, BotOutcome, StoredHistory, StoredMessage } from "./ipc"

export type BotMessageMetadata = {
  sentAtMs: number
  agent?: AgentOrigin
  kind?: BotEventKind
}

export type BotUIMessage = UIMessage<BotMessageMetadata>

function toolInput(action: BotAction): Record<string, unknown> {
  return Object.fromEntries(Object.entries(action).filter(([key]) => key !== "name"))
}

export function chunkConverter() {
  let open: { kind: "text" | "reasoning"; id: string } | null = null
  let parts = 0
  let started = false

  const close = (into: UIMessageChunk[]) => {
    if (open === null) return
    into.push({ type: open.kind === "text" ? "text-end" : "reasoning-end", id: open.id })
    open = null
  }

  const delta = (into: UIMessageChunk[], kind: "text" | "reasoning", text: string) => {
    if (open?.kind !== kind) {
      close(into)
      parts += 1
      open = { kind, id: `${kind}-${String(parts)}` }
      into.push({ type: kind === "text" ? "text-start" : "reasoning-start", id: open.id })
    }
    into.push({ type: kind === "text" ? "text-delta" : "reasoning-delta", id: open.id, delta: text })
  }

  return (chunk: BotChunk): UIMessageChunk[] => {
    const out: UIMessageChunk[] = []
    if (!started) {
      started = true
      out.push({ type: "start" })
    }
    switch (chunk.type) {
      case "text":
      case "reasoning":
        delta(out, chunk.type, chunk.delta)
        break
      case "tool-started":
        close(out)
        out.push({
          type: "tool-input-available",
          toolCallId: String(chunk.call),
          toolName: chunk.action.name,
          input: toolInput(chunk.action),
          dynamic: true,
        })
        break
      case "tool-ended":
        out.push(
          chunk.outcome.type === "failed"
            ? { type: "tool-output-error", toolCallId: String(chunk.call), errorText: chunk.outcome.reason, dynamic: true }
            : { type: "tool-output-available", toolCallId: String(chunk.call), output: chunk.outcome, dynamic: true },
        )
        break
      case "finished":
        close(out)
        out.push({ type: "finish" })
        break
      case "failed":
        close(out)
        out.push({ type: "error", errorText: chunk.message })
        break
    }
    return out
  }
}

export function isLast(chunk: BotChunk): boolean {
  return chunk.type === "finished" || chunk.type === "failed"
}

function toolPart(call: number, action: BotAction, outcome: BotOutcome | null, ended: boolean): DynamicToolUIPart {
  const base = { type: "dynamic-tool" as const, toolName: action.name, toolCallId: String(call), input: toolInput(action) }
  if (outcome === null && !ended) return { ...base, state: "input-available" }
  if (outcome === null) return { ...base, state: "output-error", errorText: "The reply ended before this finished." }
  if (outcome.type === "failed") return { ...base, state: "output-error", errorText: outcome.reason }
  return { ...base, state: "output-available", output: outcome }
}

function partsToUi(parts: StoredMessage["parts"], ended: boolean): BotUIMessage["parts"] {
  return parts.map((part) => {
    switch (part.type) {
      case "text":
        return { type: "text", text: part.text, state: "done" }
      case "reasoning":
        return { type: "reasoning", text: part.text, state: "done" }
      case "tool":
        return toolPart(part.call, part.action, part.outcome, ended)
      case "image":
        return {
          type: "file",
          mediaType: part.mimeType,
          ...(part.name !== undefined ? { filename: part.name } : {}),
          url: `data:${part.mimeType};base64,${part.data}`,
        }
    }
  })
}

export function storedMessageToUi(message: StoredMessage, id: string): BotUIMessage {
  const metadata: BotMessageMetadata = { sentAtMs: message.sentAtMs }
  if (message.agent !== undefined) metadata.agent = message.agent
  if (message.kind !== undefined) metadata.kind = message.kind
  return {
    id,
    role: message.role,
    metadata,
    parts: partsToUi(message.parts, true),
  }
}

export function storedToUi(messages: readonly StoredMessage[]): BotUIMessage[] {
  return messages.map((message, index) => storedMessageToUi(message, `stored-${String(index)}`))
}

function messageText(parts: readonly BotUIMessage["parts"][number][]): string {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

export function appendReport(messages: readonly BotUIMessage[], report: StoredMessage): BotUIMessage[] {
  const next = storedMessageToUi(
    report,
    `event-${String(report.sentAtMs)}-${report.kind ?? "system"}-${String(report.agent?.session ?? 0)}-${String(messages.length)}`,
  )
  const nextText = messageText(next.parts)
  const duplicate = messages.some(
    (existing) =>
      existing.role === "system" &&
      existing.metadata?.sentAtMs === report.sentAtMs &&
      existing.metadata.kind === report.kind &&
      existing.metadata.agent?.session === report.agent?.session &&
      messageText(existing.parts) === nextText,
  )
  if (duplicate) return [...messages]
  return [...messages, next]
}

export type UiHistory = { messages: BotUIMessage[]; replying: BotUIMessage | null }

export function historyToUi(history: StoredHistory): UiHistory {
  return {
    messages: storedToUi(history.messages),
    replying: history.replying === null ? null : { id: "replying", role: "assistant", parts: partsToUi(history.replying, false) },
  }
}
