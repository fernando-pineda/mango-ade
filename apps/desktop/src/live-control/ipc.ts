import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

export const modeSchema = v.picklist(["act", "guide"])
export type Mode = v.InferOutput<typeof modeSchema>

export const voiceEngineSchema = v.picklist(["whisper_large_v3_turbo"])
export type VoiceEngine = v.InferOutput<typeof voiceEngineSchema>

export const actionSpeedSchema = v.picklist(["deliberate", "balanced", "fast"])
export type ActionSpeed = v.InferOutput<typeof actionSpeedSchema>

export const plannerKindSchema = v.picklist(["local", "cerebras"])
export type PlannerKind = v.InferOutput<typeof plannerKindSchema>

export const settingsSchema = v.object({
  engine: plannerKindSchema,
  local_server: v.string(),
  local_models: v.string(),
  model: v.string(),
  base_url: v.string(),
  vault_key: v.string(),
  escalation_model: v.string(),
  escalate_on_stall: v.boolean(),
  reasoning: v.picklist(["none", "low", "medium", "high"]),
  action_speed: actionSpeedSchema,
  custom_instructions: v.string(),
  history_frames: v.number(),
  coordinate_space: v.picklist(["normalized", "frame_pixels"]),
  mode: modeSchema,
  hotkey: v.string(),
  pause_on_user_input: v.boolean(),
  overlay: v.boolean(),
  speak_feedback: v.boolean(),
  voice_engine: voiceEngineSchema,
  voice_language: v.picklist(["auto", "es", "en"]),
  vad_sensitivity: v.number(),
  stability_ms: v.number(),
  microphone: v.string(),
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
  enabled: v.boolean(),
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
  "loading",
  "listening",
  "seeing",
  "thinking",
  "acting",
  "settling",
  "holding",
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
  | v.InferOutput<typeof errorSchema>
  | { type: "voice-model"; status: VoiceModelStatus }
  | { type: "enabled"; enabled: boolean }
  | { type: "level"; rms: number }
  | { type: "hotkey" }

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

export const localModelSchema = v.object({
  found: v.boolean(),
  running: v.boolean(),
  server: v.nullable(v.string()),
  model: v.nullable(v.string()),
  reason: v.nullable(v.string()),
})
export type LocalModel = v.InferOutput<typeof localModelSchema>

export async function localModel(): Promise<LocalModel> {
  return v.parse(localModelSchema, await invoke("live_control_local_model"))
}

export async function setLiveEnabled(enabled: boolean): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("live_control_set_enabled", { enabled }))
}

export async function stopLive(): Promise<void> {
  await invoke("live_control_stop")
}

const microphoneSchema = v.object({ id: v.string(), name: v.string(), default: v.boolean() })
export type Microphone = v.InferOutput<typeof microphoneSchema>

export async function openLiveLogs(): Promise<void> {
  await invoke("live_control_open_logs")
}

export async function microphones(): Promise<Microphone[]> {
  return v.parse(v.array(microphoneSchema), await invoke("live_control_microphones"))
}

export async function voiceModels(): Promise<VoiceModelStatus[]> {
  return v.parse(v.array(voiceModelStatusSchema), await invoke("live_control_voice_models"))
}

export async function downloadVoiceModel(engine: VoiceEngine): Promise<void> {
  await invoke("live_control_download_voice_model", { engine })
}

export async function cancelVoiceModelDownload(engine: VoiceEngine): Promise<void> {
  await invoke("live_control_cancel_voice_model_download", { engine })
}

export async function deleteVoiceModel(engine: VoiceEngine): Promise<LiveSettings> {
  return v.parse(settingsSchema, await invoke("live_control_delete_voice_model", { engine }))
}

export async function onLiveEvents(handler: (event: LiveEvent) => void): Promise<UnlistenFn> {
  const unlisten = await Promise.all([
    listen("live-control://state", (event) => {
      handler(v.parse(stateEventSchema, event.payload))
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
    listen("live-control://enabled", (event) => {
      handler({ type: "enabled", enabled: v.parse(v.boolean(), event.payload) })
    }),
    listen("live-control://hotkey", () => {
      handler({ type: "hotkey" })
    }),
  ])
  return () => {
    for (const stop of unlisten) stop()
  }
}
