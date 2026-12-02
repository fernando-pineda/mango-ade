import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

import { placeIdSchema, protocolWarningSchema, type PlaceId } from "@/lib/ipc"

export const voiceProviderSchema = v.picklist(["fish-audio", "eleven-labs", "mistral"])
export const sttProviderSchema = v.picklist(["auto", "fish-audio", "eleven-labs", "open-ai", "mistral"])

const voiceSettingsSchema = v.object({
  supported: v.boolean(),
  enabled: v.boolean(),
  ttsProvider: voiceProviderSchema,
  sttProvider: sttProviderSchema,
  fishVoiceId: v.nullable(v.string()),
  fishModel: v.nullable(v.string()),
  elevenlabsVoiceId: v.nullable(v.string()),
  elevenlabsModel: v.nullable(v.string()),
  mistralVoiceId: v.nullable(v.string()),
  mistralModel: v.nullable(v.string()),
  quietHoursEnabled: v.boolean(),
  quietHoursStart: v.string(),
  quietHoursEnd: v.string(),
  maxCallDurationSecs: v.number(),
  defaultCooldownSecs: v.number(),
  hasFishApiKey: v.boolean(),
  hasElevenlabsApiKey: v.boolean(),
  hasOpenaiApiKey: v.boolean(),
  hasMistralApiKey: v.boolean(),
  protocolWarning: v.optional(v.nullable(protocolWarningSchema)),
})

const voiceOptionSchema = v.object({
  id: v.string(),
  name: v.string(),
  description: v.nullable(v.string()),
})

const audioClipSchema = v.object({
  mimeType: v.string(),
  base64: v.string(),
})

const avatarSchema = v.object({
  shape: v.string(),
  color: v.string(),
})

const callTurnSchema = v.object({
  speaker: v.picklist(["user", "bot"]),
  text: v.string(),
  atMs: v.number(),
})

const callSnapshotSchema = v.object({
  place: placeIdSchema,
  callId: v.string(),
  bot: v.number(),
  botName: v.string(),
  botAvatar: avatarSchema,
  direction: v.picklist(["outbound-bot", "inbound-user"]),
  state: v.picklist(["ringing", "active", "ended"]),
  endReason: v.nullable(
    v.picklist(["declined", "missed", "ended-by-user", "ended-by-bot", "failed"]),
  ),
  reason: v.string(),
  openingLine: v.string(),
  startedAtMs: v.number(),
  answeredAtMs: v.nullable(v.number()),
  endedAtMs: v.nullable(v.number()),
  turns: v.array(callTurnSchema),
})

const callWithAudioSchema = v.object({
  call: callSnapshotSchema,
  openingAudio: v.nullable(audioClipSchema),
})

const callTurnReplySchema = v.object({
  callId: v.string(),
  userTranscript: v.string(),
  botText: v.string(),
  audio: audioClipSchema,
})

const callEventSchema = v.variant("kind", [
  v.object({
    kind: v.literal("updated"),
    place: placeIdSchema,
    call: callSnapshotSchema,
  }),
  v.object({
    kind: v.literal("spokenUpdate"),
    place: placeIdSchema,
    callId: v.string(),
    text: v.string(),
    audio: audioClipSchema,
  }),
])

export type VoiceProvider = v.InferOutput<typeof voiceProviderSchema>
export type SttProvider = v.InferOutput<typeof sttProviderSchema>
export type VoiceSettings = v.InferOutput<typeof voiceSettingsSchema>
export type VoiceOption = v.InferOutput<typeof voiceOptionSchema>
export type AudioClip = v.InferOutput<typeof audioClipSchema>
export type CallTurn = v.InferOutput<typeof callTurnSchema>
export type CallSnapshot = v.InferOutput<typeof callSnapshotSchema>
export type CallWithAudio = v.InferOutput<typeof callWithAudioSchema>
export type CallTurnReply = v.InferOutput<typeof callTurnReplySchema>
export type CallEvent = v.InferOutput<typeof callEventSchema>

export type VoiceSettingsUpdate = {
  enabled: boolean
  ttsProvider: VoiceProvider
  sttProvider: SttProvider
  fishVoiceId: string | null
  fishModel: string | null
  elevenlabsVoiceId: string | null
  elevenlabsModel: string | null
  mistralVoiceId: string | null
  mistralModel: string | null
  quietHoursEnabled: boolean
  quietHoursStart: string
  quietHoursEnd: string
  maxCallDurationSecs: number
  defaultCooldownSecs: number
  fishApiKey: string | null
  elevenlabsApiKey: string | null
  openaiApiKey: string | null
  mistralApiKey: string | null
}

export async function getVoiceSettings(place: PlaceId): Promise<VoiceSettings> {
  return v.parse(voiceSettingsSchema, await invoke("voice_settings", { place }))
}

export async function saveVoiceSettings(place: PlaceId, settings: VoiceSettingsUpdate): Promise<VoiceSettings> {
  return v.parse(voiceSettingsSchema, await invoke("save_voice_settings", { place, settings }))
}

export async function listVoices(place: PlaceId, provider: VoiceProvider): Promise<VoiceOption[]> {
  return v.parse(v.array(voiceOptionSchema), await invoke("voice_list_voices", { place, provider }))
}

export async function testVoice(
  place: PlaceId,
  provider: VoiceProvider,
  voiceId: string | null,
  model: string | null,
  text?: string | null,
): Promise<AudioClip> {
  return v.parse(
    audioClipSchema,
    await invoke("voice_test", {
      place,
      provider,
      voiceId,
      model,
      text: text ?? null,
    }),
  )
}

export async function getActiveCall(place: PlaceId): Promise<CallSnapshot | null> {
  return v.parse(v.nullable(callSnapshotSchema), await invoke("active_call", { place }))
}

export async function startUserCall(place: PlaceId, bot: number): Promise<CallWithAudio> {
  return v.parse(callWithAudioSchema, await invoke("start_user_call", { place, bot }))
}

export async function answerCall(place: PlaceId, callId: string): Promise<CallWithAudio> {
  return v.parse(callWithAudioSchema, await invoke("answer_call", { place, callId }))
}

export async function declineCall(place: PlaceId, callId: string): Promise<CallSnapshot> {
  return v.parse(callSnapshotSchema, await invoke("decline_call", { place, callId }))
}

export async function endCall(place: PlaceId, callId: string): Promise<CallSnapshot> {
  return v.parse(callSnapshotSchema, await invoke("end_call", { place, callId }))
}

export async function sendCallAudioTurn(
  place: PlaceId,
  callId: string,
  mimeType: string,
  audioBase64: string,
): Promise<CallTurnReply> {
  return v.parse(
    callTurnReplySchema,
    await invoke("send_call_audio_turn", { place, callId, mimeType, audioBase64 }),
  )
}

export async function sendCallTextTurn(place: PlaceId, callId: string, text: string): Promise<CallTurnReply> {
  return v.parse(callTurnReplySchema, await invoke("send_call_text_turn", { place, callId, text }))
}

export function onCallEvent(handler: (event: CallEvent) => void): Promise<UnlistenFn> {
  return listen<unknown>("call-event", (event) => {
    handler(v.parse(callEventSchema, event.payload))
  })
}
