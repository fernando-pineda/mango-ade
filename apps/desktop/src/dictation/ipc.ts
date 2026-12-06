import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

export const modifierKeySchema = v.picklist([
  "rightOption",
  "fn",
  "rightCommand",
  "rightControl",
  "leftOption",
  "leftControl",
])

export const comboModifierSchema = v.picklist(["command", "option", "control", "shift"])

export const hotkeySpecSchema = v.variant("kind", [
  v.object({ kind: v.literal("modifier"), key: modifierKeySchema }),
  v.object({
    kind: v.literal("combo"),
    modifiers: v.array(comboModifierSchema),
    code: v.string(),
    label: v.string(),
  }),
])

export const dictationPhaseSchema = v.picklist(["idle", "listening", "locked", "transcribing", "pasted", "error"])

const dictationEventSchema = v.object({
  phase: dictationPhaseSchema,
  level: v.number(),
  text: v.nullable(v.string()),
  error: v.nullable(v.string()),
  autoPasted: v.boolean(),
})

export type ComboModifier = v.InferOutput<typeof comboModifierSchema>
export type HotkeySpec = v.InferOutput<typeof hotkeySpecSchema>
export type DictationPhase = v.InferOutput<typeof dictationPhaseSchema>
export type DictationEvent = v.InferOutput<typeof dictationEventSchema>

export function formatHotkey(hotkey: HotkeySpec): string {
  if (hotkey.kind === "combo") return hotkey.label
  switch (hotkey.key) {
    case "rightOption":
      return "Right ⌥"
    case "fn":
      return "Fn / Globe"
    case "rightCommand":
      return "Right ⌘"
    case "rightControl":
      return "Right ⌃"
    case "leftOption":
      return "Left ⌥"
    case "leftControl":
      return "Left ⌃"
  }
}

const MODIFIER_CODES = new Set([
  "MetaLeft",
  "MetaRight",
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
])

export function hotkeyFromKeyboardEvent(event: KeyboardEvent): HotkeySpec | null {
  if (event.code === "Escape") return null

  if (MODIFIER_CODES.has(event.code)) {
    if (event.code === "AltRight") return { kind: "modifier", key: "rightOption" }
    if (event.code === "AltLeft") return { kind: "modifier", key: "leftOption" }
    if (event.code === "MetaRight") return { kind: "modifier", key: "rightCommand" }
    if (event.code === "ControlRight") return { kind: "modifier", key: "rightControl" }
    if (event.code === "ControlLeft") return { kind: "modifier", key: "leftControl" }
    return null
  }

  const modifiers: ComboModifier[] = []
  const parts: string[] = []
  if (event.ctrlKey) {
    modifiers.push("control")
    parts.push("⌃")
  }
  if (event.altKey) {
    modifiers.push("option")
    parts.push("⌥")
  }
  if (event.shiftKey) {
    modifiers.push("shift")
    parts.push("⇧")
  }
  if (event.metaKey) {
    modifiers.push("command")
    parts.push("⌘")
  }
  if (modifiers.length === 0) return null

  const keyLabel = formatDomCode(event.code)
  if (!keyLabel) return null
  parts.push(keyLabel)
  return {
    kind: "combo",
    modifiers,
    code: event.code,
    label: parts.join(""),
  }
}

function formatDomCode(code: string): string | null {
  if (code.startsWith("Key") && code.length === 4) return code.slice(3)
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5)
  if (/^F([1-9]|1[0-2])$/.test(code)) return code
  switch (code) {
    case "Space":
      return "Space"
    case "Enter":
      return "Return"
    case "Tab":
      return "Tab"
    case "Backspace":
      return "Delete"
    case "Backquote":
      return "`"
    case "Minus":
      return "-"
    case "Equal":
      return "="
    case "BracketLeft":
      return "["
    case "BracketRight":
      return "]"
    case "Backslash":
      return "\\"
    case "Semicolon":
      return ";"
    case "Quote":
      return "'"
    case "Comma":
      return ","
    case "Period":
      return "."
    case "Slash":
      return "/"
    default:
      return null
  }
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB"
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`
  return `${Math.round(mb).toString()} MB`
}

export function onDictationState(handler: (event: DictationEvent) => void): Promise<UnlistenFn> {
  return listen("dictation-state", (event) => {
    handler(v.parse(dictationEventSchema, event.payload))
  })
}
