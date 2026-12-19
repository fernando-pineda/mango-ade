import { messageText } from "./chat-model"
import type { MessageDto, UiComponent } from "./ipc"

type UiOption = Extract<UiComponent, { kind: "ui_options" }>["options"][number]

const SELECTION_REPLY = /^\[Selected UI option ".+" \([^\s()]+\)\]$/

export function selectionText(option: UiOption): string {
  return `[Selected UI option "${option.title}" (${option.id})]`
}

export function isUiOptionSelection(message: MessageDto): boolean {
  return message.role === "user" && message.kind === undefined && message.parts.length > 0 && message.parts.every((part) => part.type === "text") && SELECTION_REPLY.test(messageText(message))
}
