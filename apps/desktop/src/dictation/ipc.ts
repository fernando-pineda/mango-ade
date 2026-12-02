import { invoke } from "@tauri-apps/api/core"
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

export const engineKindSchema = v.picklist(["local", "cloud"])
export const localModelIdSchema = v.picklist(["parakeetTdtV3Int8"])
export const cloudProviderSchema = v.picklist(["groq", "openAi", "mistral", "custom"])
export const dictationPhaseSchema = v.picklist(["idle", "listening", "locked", "transcribing", "pasted", "error"])
export const permissionStateSchema = v.picklist(["granted", "denied", "notDetermined", "unknown", "unsupported"])
export const permissionKindSchema = v.picklist(["microphone", "accessibility", "inputMonitoring"])
export const downloadStateSchema = v.picklist(["downloading", "completed", "cancelled", "error"])

const cloudProviderPublicSchema = v.object({
  provider: cloudProviderSchema,
  model: v.string(),
  baseUrl: v.string(),
  hasApiKey: v.boolean(),
  apiKeyHint: v.nullable(v.string()),
  language: v.nullable(v.string()),
})

const dictationConfigPublicSchema = v.object({
  enabled: v.boolean(),
  hotkey: hotkeySpecSchema,
  engine: engineKindSchema,
  localModel: localModelIdSchema,
  idleUnloadSecs: v.nullable(v.number()),
  cloud: cloudProviderPublicSchema,
  autoPaste: v.boolean(),
  showOverlay: v.boolean(),
  inputDevice: v.nullable(v.string()),
})

const localModelStatusSchema = v.object({
  id: localModelIdSchema,
  name: v.string(),
  downloaded: v.boolean(),
  loaded: v.boolean(),
  downloading: v.boolean(),
  diskBytes: v.number(),
  approxTotalBytes: v.number(),
})

const permissionsStatusSchema = v.object({
  supported: v.boolean(),
  microphone: permissionStateSchema,
  accessibility: permissionStateSchema,
  inputMonitoring: permissionStateSchema,
})

const inputDeviceInfoSchema = v.object({
  id: v.string(),
  name: v.string(),
  isDefault: v.boolean(),
})

const dictationStatusSchema = v.object({
  config: dictationConfigPublicSchema,
  model: localModelStatusSchema,
  permissions: permissionsStatusSchema,
  inputDevices: v.array(inputDeviceInfoSchema),
  phase: dictationPhaseSchema,
  hotkeyError: v.nullable(v.string()),
})

const dictationEventSchema = v.object({
  phase: dictationPhaseSchema,
  level: v.number(),
  text: v.nullable(v.string()),
  error: v.nullable(v.string()),
  autoPasted: v.boolean(),
})

const downloadProgressSchema = v.object({
  modelId: localModelIdSchema,
  state: downloadStateSchema,
  downloadedBytes: v.number(),
  totalBytes: v.number(),
  percent: v.number(),
  currentFile: v.nullable(v.string()),
  error: v.nullable(v.string()),
})

export type ModifierKey = v.InferOutput<typeof modifierKeySchema>
export type ComboModifier = v.InferOutput<typeof comboModifierSchema>
export type HotkeySpec = v.InferOutput<typeof hotkeySpecSchema>
export type EngineKind = v.InferOutput<typeof engineKindSchema>
export type LocalModelId = v.InferOutput<typeof localModelIdSchema>
export type CloudProvider = v.InferOutput<typeof cloudProviderSchema>
export type DictationPhase = v.InferOutput<typeof dictationPhaseSchema>
export type PermissionState = v.InferOutput<typeof permissionStateSchema>
export type PermissionKind = v.InferOutput<typeof permissionKindSchema>
export type DictationConfigPublic = v.InferOutput<typeof dictationConfigPublicSchema>
export type LocalModelStatus = v.InferOutput<typeof localModelStatusSchema>
export type PermissionsStatus = v.InferOutput<typeof permissionsStatusSchema>
export type InputDeviceInfo = v.InferOutput<typeof inputDeviceInfoSchema>
export type DictationStatus = v.InferOutput<typeof dictationStatusSchema>
export type DictationEvent = v.InferOutput<typeof dictationEventSchema>
export type DownloadProgress = v.InferOutput<typeof downloadProgressSchema>

export type CloudProviderPatch = {
  provider: CloudProvider
  model: string
  baseUrl: string
  apiKey?: string | null
  clearApiKey?: boolean
  language: string | null
}

export type DictationConfigPatch = {
  enabled: boolean
  hotkey: HotkeySpec
  engine: EngineKind
  localModel: LocalModelId
  idleUnloadSecs: number | null
  cloud: CloudProviderPatch
  autoPaste: boolean
  showOverlay: boolean
  inputDevice: string | null
}

export const CLOUD_PROVIDER_DEFAULTS: Record<CloudProvider, { label: string; model: string; placeholderUrl: string }> = {
  groq: {
    label: "Groq",
    model: "whisper-large-v3-turbo",
    placeholderUrl: "https://api.groq.com/openai/v1",
  },
  openAi: {
    label: "OpenAI",
    model: "gpt-4o-mini-transcribe",
    placeholderUrl: "https://api.openai.com/v1",
  },
  mistral: {
    label: "Mistral",
    model: "voxtral-mini-latest",
    placeholderUrl: "https://api.mistral.ai/v1",
  },
  custom: {
    label: "Custom (OpenAI-compatible)",
    model: "whisper-1",
    placeholderUrl: "https://your-endpoint.example/v1",
  },
}

export const MODIFIER_PRESETS: readonly { key: ModifierKey; label: string }[] = [
  { key: "rightOption", label: "Right ⌥" },
  { key: "fn", label: "Fn / Globe" },
  { key: "rightCommand", label: "Right ⌘" },
  { key: "rightControl", label: "Right ⌃" },
]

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

export function hotkeyEquals(a: HotkeySpec, b: HotkeySpec): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "modifier" && b.kind === "modifier") return a.key === b.key
  if (a.kind === "combo" && b.kind === "combo") {
    return (
      a.code === b.code &&
      a.modifiers.length === b.modifiers.length &&
      a.modifiers.every((mod, idx) => mod === b.modifiers[idx])
    )
  }
  return false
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

export async function getDictationStatus(): Promise<DictationStatus> {
  return v.parse(dictationStatusSchema, await invoke("dictation_get_status"))
}

export async function saveDictationConfig(config: DictationConfigPatch): Promise<DictationStatus> {
  return v.parse(dictationStatusSchema, await invoke("dictation_save_config", { config }))
}

export async function downloadDictationModel(): Promise<void> {
  await invoke("dictation_download_model")
}

export async function cancelDictationDownload(): Promise<void> {
  await invoke("dictation_cancel_download")
}

export async function deleteDictationModel(): Promise<DictationStatus> {
  return v.parse(dictationStatusSchema, await invoke("dictation_delete_model"))
}

export async function testDictationCloud(cloud?: CloudProviderPatch): Promise<string> {
  return v.parse(v.string(), await invoke("dictation_test_cloud", { cloud: cloud ?? null }))
}

export async function openDictationPermissionSettings(kind: PermissionKind): Promise<void> {
  await invoke("dictation_open_permission_settings", { kind })
}

export async function triggerDictationTest(): Promise<DictationPhase> {
  return v.parse(dictationPhaseSchema, await invoke("dictation_trigger_test"))
}

export function onDictationState(handler: (event: DictationEvent) => void): Promise<UnlistenFn> {
  return listen("dictation-state", (event) => {
    handler(v.parse(dictationEventSchema, event.payload))
  })
}

export function onDictationDownloadProgress(handler: (progress: DownloadProgress) => void): Promise<UnlistenFn> {
  return listen("dictation-download-progress", (event) => {
    handler(v.parse(downloadProgressSchema, event.payload))
  })
}
