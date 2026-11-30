import type { DynamicToolUIPart, UIMessage, UIMessageChunk } from "ai"

import type { BotAction, BotChunk, BotOutcome, StoredHistory, StoredMessage } from "./ipc"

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

function partsToUi(parts: StoredMessage["parts"], ended: boolean): UIMessage["parts"] {
  return parts.map((part) => {
    switch (part.type) {
      case "text":
        return { type: "text", text: part.text, state: "done" }
      case "reasoning":
        return { type: "reasoning", text: part.text, state: "done" }
      case "tool":
        return toolPart(part.call, part.action, part.outcome, ended)
    }
  })
}

export function storedToUi(messages: readonly StoredMessage[]): UIMessage[] {
  return messages.map((message, index) => ({
    id: `stored-${String(index)}`,
    role: message.role,
    parts: partsToUi(message.parts, true),
  }))
}

export type UiHistory = { messages: UIMessage[]; replying: UIMessage | null }

export function historyToUi(history: StoredHistory): UiHistory {
  return {
    messages: storedToUi(history.messages),
    replying: history.replying === null ? null : { id: "replying", role: "assistant", parts: partsToUi(history.replying, false) },
  }
}
