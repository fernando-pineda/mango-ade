import type { LiveSettings, LiveStatus, Step } from "./ipc"

export const SETTINGS: LiveSettings = {
  model: "qwen-3.8-27b",
  base_url: "https://api.cerebras.ai/v1",
  vault_key: "litellm-cerebras-api-key",
  escalation_model: "inkling-2-small",
  escalate_on_stall: true,
  action_speed: "balanced",
  custom_instructions: "Use Apple Mail for email.",
  history_frames: 2,
  coordinate_space: "normalized",
  mode: "act",
  hotkey: "Ctrl+Space",
  confirm_sensitive: true,
  pause_on_user_input: true,
  overlay: true,
  speak_feedback: false,
  voice_engine: "apple_on_device",
  voice_language: "auto",
  vad_sensitivity: 0.6,
  stability_ms: 180,
}

export const STATUS: LiveStatus = {
  platform: "macos",
  driver: "macos",
  available: true,
  reason: null,
  running: true,
  listening: false,
  hudOpen: false,
  settings: SETTINGS,
  voiceCatalog: [
    { engine: "apple_on_device", label: "Apple On-Device", detail: "Built in.", sizeMb: 0, download: false },
    { engine: "parakeet_tdt_v3", label: "Parakeet TDT v3", detail: "Neural Engine.", sizeMb: 470, download: true },
    { engine: "whisper_large_v3_turbo", label: "Whisper Large v3 Turbo", detail: "WhisperKit.", sizeMb: 1600, download: true },
  ],
}

export function step(change: Partial<Step> = {}): Step {
  return {
    step: 1,
    mode: "act",
    goal: "entra a mi correo",
    captureMs: 1.2,
    axMs: 0.8,
    inferenceMs: 238,
    serverMs: 42,
    execMs: 61,
    settleMs: 140,
    totalMs: 441,
    model: "qwen-3.8-27b",
    escalated: false,
    framesSent: 1,
    actions: [{ kind: "open_url", detail: "open_url https://mail.google.com", outcome: "executed" }],
    overlayAnnotations: 0,
    summary: "Opening Gmail",
    tokensPerSec: 1800,
    app: "Safari",
    cancelled: false,
    ...change,
  }
}
