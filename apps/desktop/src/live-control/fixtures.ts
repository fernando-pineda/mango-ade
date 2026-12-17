import type { LiveSettings, LiveStatus } from "./ipc"

export const SETTINGS: LiveSettings = {
  engine: "swooplet",
  local_server: "",
  local_models: "",
  model: "qwen-3.8-27b",
  base_url: "https://api.cerebras.ai/v1",
  vault_key: "litellm-cerebras-api-key",
  escalation_model: "inkling-2-small",
  escalate_on_stall: true,
  reasoning: "high",
  action_speed: "balanced",
  custom_instructions: "Use Apple Mail for email.",
  history_frames: 2,
  coordinate_space: "normalized",
  mode: "act",
  hotkey: "Ctrl+Space",
  pause_on_user_input: true,
  overlay: true,
  speak_feedback: false,
  voice_engine: "whisper_large_v3_turbo",
  voice_language: "auto",
  vad_sensitivity: 0.6,
  stability_ms: 180,
  microphone: "",
}

export const STATUS: LiveStatus = {
  platform: "macos",
  driver: "macos",
  available: true,
  reason: null,
  running: true,
  listening: false,
  enabled: false,
  settings: SETTINGS,
  voiceCatalog: [
    { engine: "whisper_large_v3_turbo", label: "Whisper Large v3 Turbo", detail: "WhisperKit.", sizeMb: 632, download: true },
  ],
}
