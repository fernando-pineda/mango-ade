import { Channel, invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

const statusSchema = v.object({
  supported: v.boolean(),
  configured: v.boolean(),
  keyEntry: v.string(),
  voice: v.string(),
  model: v.string(),
  voices: v.array(v.string()),
  models: v.array(v.string()),
})

export type VoiceStatus = v.InferOutput<typeof statusSchema>

const eventSchema = v.variant("type", [
  v.object({ type: v.literal("connecting") }),
  v.object({ type: v.literal("live") }),
  v.object({ type: v.literal("audio"), pcm: v.string() }),
  v.object({ type: v.literal("transcript"), speaker: v.picklist(["owner", "agent"]), text: v.string() }),
  v.object({ type: v.literal("interrupted") }),
  v.object({ type: v.literal("turnComplete") }),
  v.object({ type: v.literal("tool"), name: v.string(), running: v.boolean() }),
  v.object({ type: v.literal("ended"), reason: v.nullable(v.string()) }),
])

export type VoiceEventDto = v.InferOutput<typeof eventSchema>

export async function voiceStatus(place: PlaceId): Promise<VoiceStatus> {
  return v.parse(statusSchema, await invoke("voice_status", { place }))
}

export async function setVoiceSettings(place: PlaceId, voice: string, model: string): Promise<VoiceStatus> {
  return v.parse(statusSchema, await invoke("voice_set_settings", { place, voice, model }))
}

export async function startVoice(place: PlaceId, bot: number, onEvent: (event: VoiceEventDto) => void): Promise<number> {
  const events = new Channel((raw) => {
    const parsed = v.safeParse(eventSchema, raw)
    onEvent(parsed.success ? parsed.output : { type: "ended", reason: "Voice Mode sent something this app cannot read." })
  })
  return v.parse(v.number(), await invoke("voice_start", { place, bot, events }))
}

export async function sendVoiceAudio(call: number, pcm: string): Promise<void> {
  await invoke("voice_audio", { call, pcm })
}

export async function hangupVoice(call: number): Promise<void> {
  await invoke("voice_hangup", { call })
}
