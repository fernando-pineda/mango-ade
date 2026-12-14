import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

export const modeSchema = v.picklist(["act", "guide"])
export type Mode = v.InferOutput<typeof modeSchema>

export const voiceEngineSchema = v.picklist(["apple_on_device", "parakeet_tdt_v3", "whisper_large_v3_turbo"])
export type VoiceEngine = v.InferOutput<typeof voiceEngineSchema>

export const actionSpeedSchema = v.picklist(["deliberate", "balanced", "fast"])
export type ActionSpeed = v.InferOutput<typeof actionSpeedSchema>

export const settingsSchema = v.object({
  model: v.string(),
  base_url: v.string(),
  vault_key: v.string(),
  escalation_model: v.string(),
  escalate_on_stall: v.boolean(),
  action_speed: actionSpeedSchema,
  custom_instructions: v.string(),
  history_frames: v.number(),
  coordinate_space: v.picklist(["normalized", "frame_pixels"]),
  mode: modeSchema,
  hotkey: v.string(),
  confirm_sensitive: v.boolean(),
  pause_on_user_input: v.boolean(),
  overlay: v.boolean(),
  speak_feedback: v.boolean(),
  voice_engine: voiceEngineSchema,
  voice_language: v.picklist(["auto", "es", "en"]),
  vad_sensitivity: v.number(),
  stability_ms: v.number(),
})
export type LiveSettings = v.InferOutput<typeof settingsSchema>

const voiceModelInfoSchema = v.object({
  engine: voiceEngineSchema,
  label: v.string(),
  detail: v.string(),
  sizeMb: v.number(),
  download: v.boolean(),
})
export type VoiceModelInfo = v.InferOutput<typeof voiceModelInfoSchema>

export const statusSchema = v.object({
  platform: v.picklist(["macos", "linux", "other"]),
  driver: v.nullable(v.string()),
  available: v.boolean(),
  reason: v.nullable(v.string()),
  running: v.boolean(),
  listening: v.boolean(),
  hudOpen: v.boolean(),
  settings: settingsSchema,
  voiceCatalog: v.array(voiceModelInfoSchema),
})
export type LiveStatus = v.InferOutput<typeof statusSchema>

const permissionStateSchema = v.picklist(["granted", "denied", "not_determined", "not_required"])
export type PermissionState = v.InferOutput<typeof permissionStateSchema>
export const permissionsSchema = v.object({
  screenRecording: permissionStateSchema,
  accessibility: permissionStateSchema,
  microphone: permissionStateSchema,
  speechRecognition: permissionStateSchema,
})
export type LivePermissions = v.InferOutput<typeof permissionsSchema>
export type PermissionKind = "screen_recording" | "accessibility" | "microphone" | "speech_recognition"

export const probeSchema = v.object({
  ok: v.boolean(),
  model: v.string(),
  serverMs: v.nullable(v.number()),
  wallMs: v.number(),
  availableModels: v.array(v.string()),
  error: v.nullable(v.string()),
})
export type LatencyProbe = v.InferOutput<typeof probeSchema>

export const liveStateSchema = v.picklist([
  "idle",
  "listening",
  "seeing",
  "thinking",
  "acting",
  "settling",
  "holding",
  "confirming",
  "paused",
  "paused_by_user",
  "done",
  "error",
])
export type LiveStateName = v.InferOutput<typeof liveStateSchema>

const stateEventSchema = v.object({
  type: v.literal("state"),
  state: liveStateSchema,
  goal: v.nullable(v.string()),
  mode: modeSchema,
  finalized: v.boolean(),
  detail: v.nullable(v.string()),
})
export type StateEvent = v.InferOutput<typeof stateEventSchema>

const actionRecordSchema = v.object({ kind: v.string(), detail: v.string(), outcome: v.string() })
export type ActionRecord = v.InferOutput<typeof actionRecordSchema>

export const stepSchema = v.object({
  step: v.number(),
  mode: modeSchema,
  goal: v.string(),
  captureMs: v.number(),
  axMs: v.number(),
  inferenceMs: v.number(),
  serverMs: v.nullable(v.number()),
  execMs: v.number(),
  settleMs: v.number(),
  totalMs: v.number(),
  model: v.string(),
  escalated: v.boolean(),
  framesSent: v.number(),
  actions: v.array(actionRecordSchema),
  overlayAnnotations: v.number(),
  summary: v.nullable(v.string()),
  tokensPerSec: v.nullable(v.number()),
  app: v.string(),
  cancelled: v.boolean(),
})
export type Step = v.InferOutput<typeof stepSchema>

const pointSchema = v.object({ x: v.number(), y: v.number() })
const rectSchema = v.object({ x: v.number(), y: v.number(), w: v.number(), h: v.number() })
export const overlaySchema = v.variant("op", [
  v.object({ op: v.literal("cursor"), at: pointSchema, glide_ms: v.optional(v.number(), 0) }),
  v.object({ op: v.literal("ripple"), at: pointSchema }),
  v.object({
    op: v.literal("annotate"),
    id: v.number(),
    kind: v.picklist(["box", "circle", "arrow", "callout", "note", "scoreboard"]),
    rect: rectSchema,
    label: v.optional(v.string()),
    color: v.optional(v.string()),
    text_color: v.optional(v.string()),
    background: v.optional(v.string()),
    ttl_ms: v.optional(v.number()),
  }),
  v.object({ op: v.literal("dismiss"), id: v.number() }),
  v.object({ op: v.literal("clear") }),
  v.object({ op: v.literal("hud"), state: v.string(), detail: v.optional(v.string()) }),
  v.object({ op: v.literal("hide") }),
])
export type OverlayCommand = v.InferOutput<typeof overlaySchema>

const transcriptSchema = v.object({ type: v.literal("transcript"), text: v.string(), final: v.boolean() })
const confirmationSchema = v.object({ type: v.literal("confirmation"), reason: v.string(), actions: v.array(v.record(v.string(), v.unknown())) })
const saySchema = v.object({ type: v.literal("say"), text: v.string() })
const errorSchema = v.object({ type: v.literal("error"), message: v.string() })

export const voiceModelStatusSchema = v.object({
  engine: voiceEngineSchema,
  state: v.picklist(["built_in", "not_downloaded", "downloading", "ready", "unavailable"]),
  progress: v.optional(v.number()),
  reason: v.optional(v.string()),
})
export type VoiceModelStatus = v.InferOutput<typeof voiceModelStatusSchema>

export type LiveEvent =
  | StateEvent
  | { type: "step"; step: Step }
  | { type: "overlay"; command: OverlayCommand }
  | v.InferOutput<typeof transcriptSchema>
  | v.InferOutput<typeof confirmationSchema>
  | v.InferOutput<typeof saySchema>
  | v.InferOutput<typeof errorSchema>
  | { type: "voice-model"; status: VoiceModelStatus }
  | { type: "level"; rms: number }
  | { type: "hud"; open: boolean }

export async function liveStatus(): Promise<LiveStatus> {
  return v.parse(statusSchema, await invoke("live_control_status"))
}

export async function saveLiveSettings(settings: LiveSettings): Promise<LiveSettings> {
  return v.parse(settingsSchema, await invoke("live_control_save_settings", { settings }))
}

export async function livePermissions(): Promise<LivePermissions> {
  return v.parse(permissionsSchema, await invoke("live_control_permissions"))
}

export async function requestLivePermission(kind: PermissionKind): Promise<LivePermissions> {
  return v.parse(permissionsSchema, await invoke("live_control_request_permission", { kind }))
}

export async function openLivePermissionSettings(kind: PermissionKind): Promise<void> {
  await invoke("live_control_open_permission_settings", { kind })
}

export async function testCerebras(): Promise<LatencyProbe> {
  return v.parse(probeSchema, await invoke("live_control_test_cerebras"))
}

export async function startLive(goal: string, mode: Mode): Promise<void> {
  await invoke("live_control_start", { goal, mode })
}

export async function steerLive(text: string): Promise<void> {
  await invoke("live_control_steer", { text })
}

export async function setLiveMode(mode: Mode): Promise<void> {
  await invoke("live_control_set_mode", { mode })
}

export async function pauseLive(): Promise<void> {
  await invoke("live_control_pause")
}

export async function resumeLive(): Promise<void> {
  await invoke("live_control_resume")
}

export async function stopLive(): Promise<void> {
  await invoke("live_control_stop")
}

export async function confirmLive(approve: boolean): Promise<void> {
  await invoke("live_control_confirm", { approve })
}

export async function dismissAnnotation(id: number): Promise<void> {
  await invoke("live_control_dismiss_annotation", { id })
}

export async function startVoice(): Promise<void> {
  await invoke("live_control_voice_start")
}

export async function stopVoice(): Promise<void> {
  await invoke("live_control_voice_stop")
}

export async function sendTranscript(text: string, isFinal: boolean): Promise<void> {
  await invoke("live_control_voice_transcript", { text, isFinal })
}

export async function voiceModels(): Promise<VoiceModelStatus[]> {
  return v.parse(v.array(voiceModelStatusSchema), await invoke("live_control_voice_models"))
}

export async function downloadVoiceModel(engine: VoiceEngine): Promise<void> {
  await invoke("live_control_download_voice_model", { engine })
}

export async function toggleLiveHud(): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("live_control_toggle_hud"))
}

export async function closeHud(): Promise<void> {
  await invoke("live_control_close_hud")
}

export type HudDock = "left" | "center" | "right"

export async function dockHud(edge: HudDock): Promise<void> {
  await invoke("live_control_dock_hud", { edge })
}

export async function onLiveEvents(handler: (event: LiveEvent) => void): Promise<UnlistenFn> {
  const unlisten = await Promise.all([
    listen("live-control://state", (event) => {
      handler(v.parse(stateEventSchema, event.payload))
    }),
    listen("live-control://step", (event) => {
      handler({ type: "step", step: v.parse(stepSchema, event.payload) })
    }),
    listen("live-control://overlay", (event) => {
      handler({ type: "overlay", command: v.parse(overlaySchema, event.payload) })
    }),
    listen("live-control://transcript", (event) => {
      handler(v.parse(transcriptSchema, event.payload))
    }),
    listen("live-control://confirmation", (event) => {
      handler(v.parse(confirmationSchema, event.payload))
    }),
    listen("live-control://say", (event) => {
      handler(v.parse(saySchema, event.payload))
    }),
    listen("live-control://error", (event) => {
      handler(v.parse(errorSchema, event.payload))
    }),
    listen("live-control://voice-model", (event) => {
      handler({ type: "voice-model", status: v.parse(voiceModelStatusSchema, event.payload) })
    }),
    listen("live-control://level", (event) => {
      handler({ type: "level", rms: v.parse(v.number(), event.payload) })
    }),
    listen("live-control://hud", (event) => {
      handler({ type: "hud", open: v.parse(v.boolean(), event.payload) })
    }),
  ])
  return () => {
    for (const stop of unlisten) stop()
  }
}
