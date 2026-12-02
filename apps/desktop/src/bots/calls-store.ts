import type { PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { placesStore } from "@/state/places"

import { playAudioClip, unlockCallAudio } from "./calls-audio"
import {
  answerCall,
  declineCall,
  endCall,
  getActiveCall,
  getVoiceSettings,
  onCallEvent,
  sendCallAudioTurn,
  sendCallTextTurn,
  startUserCall,
  type AudioClip,
  type CallSnapshot,
  type VoiceSettings,
} from "./calls-ipc"

export type CallLivePhase = "idle" | "ringing" | "listening" | "thinking" | "speaking"

export type ActiveCallState = {
  call: CallSnapshot | null
  phase: CallLivePhase
  muted: boolean
  ringtoneMuted: boolean
  autoVad: boolean
  audioLevel: number
  error: string | null
  busy: boolean
}

export const callStore = createStore<ActiveCallState>({
  call: null,
  phase: "idle",
  muted: false,
  ringtoneMuted: false,
  autoVad: true,
  audioLevel: 0,
  error: null,
  busy: false,
})

export const voiceSettingsCacheStore = createStore<Map<PlaceId, VoiceSettings>>(new Map())

export function isVoiceConfigured(settings: VoiceSettings | undefined): boolean {
  if (settings === undefined || !settings.supported || !settings.enabled) return false
  switch (settings.ttsProvider) {
    case "fish-audio":
      return settings.hasFishApiKey
    case "eleven-labs":
      return settings.hasElevenlabsApiKey
    case "mistral":
      return settings.hasMistralApiKey
  }
}

let stopPlayback: (() => void) | null = null

export function stopCurrentSpeech() {
  if (stopPlayback !== null) {
    const fn = stopPlayback
    stopPlayback = null
    fn()
  }
  const current = callStore.get()
  if (current.call !== null && current.call.state === "active" && current.phase === "speaking") {
    callStore.set({ ...current, phase: "listening" })
  }
}

function playBotClip(clip: AudioClip | null | undefined) {
  stopCurrentSpeech()
  if (!clip) {
    const current = callStore.get()
    if (current.call?.state === "active") {
      callStore.set({ ...current, phase: "listening" })
    }
    return
  }
  stopPlayback = playAudioClip(clip, {
    onStart: () => {
      const current = callStore.get()
      if (current.call?.state === "active") {
        callStore.set({ ...current, phase: "speaking", error: null })
      }
    },
    onEnd: () => {
      stopPlayback = null
      const current = callStore.get()
      if (current.call?.state === "active" && current.phase === "speaking") {
        callStore.set({ ...current, phase: "listening" })
      }
    },
    onError: (message) => {
      stopPlayback = null
      const current = callStore.get()
      const nextPhase =
        current.call?.state === "active" && (current.phase === "speaking" || current.phase === "thinking")
          ? "listening"
          : current.phase
      callStore.set({ ...current, phase: nextPhase, error: message })
    },
  })
}

export function applyCallSnapshot(snapshot: CallSnapshot) {
  const prev = callStore.get()
  if (snapshot.state === "ended") {
    stopCurrentSpeech()
    if (prev.call?.callId === snapshot.callId || prev.call === null) {
      callStore.set({
        ...prev,
        call: null,
        phase: "idle",
        audioLevel: 0,
        busy: false,
        error: null,
      })
    }
    return
  }
  const nextPhase: CallLivePhase =
    snapshot.state === "ringing"
      ? "ringing"
      : prev.phase === "speaking" || prev.phase === "thinking"
        ? prev.phase
        : "listening"
  callStore.set({
    ...prev,
    call: snapshot,
    phase: nextPhase,
    error: null,
  })
}

export async function refreshVoiceSettings(place: PlaceId): Promise<VoiceSettings | null> {
  try {
    const settings = await getVoiceSettings(place)
    const next = new Map(voiceSettingsCacheStore.get())
    next.set(place, settings)
    voiceSettingsCacheStore.set(next)
    return settings
  } catch {
    return null
  }
}

export function updateCachedVoiceSettings(place: PlaceId, settings: VoiceSettings) {
  const next = new Map(voiceSettingsCacheStore.get())
  next.set(place, settings)
  voiceSettingsCacheStore.set(next)
}

export async function syncActiveCall(place: PlaceId): Promise<CallSnapshot | null> {
  try {
    const active = await getActiveCall(place)
    if (active !== null) {
      applyCallSnapshot(active)
    }
    return active
  } catch {
    return null
  }
}

export async function startCallWithBot(place: PlaceId, bot: number): Promise<void> {
  unlockCallAudio()
  const prev = callStore.get()
  callStore.set({ ...prev, busy: true, error: null })
  try {
    const { call, openingAudio } = await startUserCall(place, bot)
    callStore.set({
      ...callStore.get(),
      call,
      phase: openingAudio ? "speaking" : "listening",
      busy: false,
      error: null,
    })
    playBotClip(openingAudio)
  } catch (failure: unknown) {
    callStore.set({
      ...callStore.get(),
      busy: false,
      error: String(failure),
    })
    throw failure
  }
}

export async function acceptIncomingCall(): Promise<void> {
  unlockCallAudio()
  const current = callStore.get()
  if (current.call === null) return
  callStore.set({ ...current, busy: true, error: null })
  try {
    const { call, openingAudio } = await answerCall(current.call.place, current.call.callId)
    callStore.set({
      ...callStore.get(),
      call,
      phase: openingAudio ? "speaking" : "listening",
      busy: false,
      error: null,
    })
    playBotClip(openingAudio)
  } catch (failure: unknown) {
    callStore.set({
      ...callStore.get(),
      busy: false,
      error: String(failure),
    })
  }
}

export async function rejectIncomingCall(): Promise<void> {
  const current = callStore.get()
  if (current.call === null) return
  stopCurrentSpeech()
  callStore.set({ ...current, busy: true, error: null })
  try {
    await declineCall(current.call.place, current.call.callId)
  } catch (failure: unknown) {
    report(failure)
  } finally {
    callStore.set({
      ...callStore.get(),
      call: null,
      phase: "idle",
      audioLevel: 0,
      busy: false,
      error: null,
    })
  }
}

export async function hangupActiveCall(): Promise<void> {
  const current = callStore.get()
  if (current.call === null) return
  stopCurrentSpeech()
  callStore.set({ ...current, busy: true, error: null })
  try {
    await endCall(current.call.place, current.call.callId)
  } catch (failure: unknown) {
    report(failure)
  } finally {
    callStore.set({
      ...callStore.get(),
      call: null,
      phase: "idle",
      audioLevel: 0,
      busy: false,
      error: null,
    })
  }
}

export async function submitCallAudioTurn(mimeType: string, audioBase64: string): Promise<void> {
  const current = callStore.get()
  if (current.call === null || current.call.state !== "active") return
  stopCurrentSpeech()
  callStore.set({ ...current, phase: "thinking", busy: true, error: null })
  try {
    const reply = await sendCallAudioTurn(current.call.place, current.call.callId, mimeType, audioBase64)
    const latest = callStore.get()
    if (latest.call?.callId !== reply.callId) return
    callStore.set({ ...latest, busy: false, error: null })
    playBotClip(reply.audio)
  } catch (failure: unknown) {
    const latest = callStore.get()
    callStore.set({
      ...latest,
      phase: latest.call?.state === "active" ? "listening" : "idle",
      busy: false,
      error: String(failure),
    })
  }
}

export async function submitCallTextTurn(text: string): Promise<void> {
  const current = callStore.get()
  const trimmed = text.trim()
  if (trimmed === "" || current.call === null || current.call.state !== "active") return
  stopCurrentSpeech()
  callStore.set({ ...current, phase: "thinking", busy: true, error: null })
  try {
    const reply = await sendCallTextTurn(current.call.place, current.call.callId, trimmed)
    const latest = callStore.get()
    if (latest.call?.callId !== reply.callId) return
    callStore.set({ ...latest, busy: false, error: null })
    playBotClip(reply.audio)
  } catch (failure: unknown) {
    const latest = callStore.get()
    callStore.set({
      ...latest,
      phase: latest.call?.state === "active" ? "listening" : "idle",
      busy: false,
      error: String(failure),
    })
  }
}

export function setCallMuted(muted: boolean) {
  const current = callStore.get()
  callStore.set({ ...current, muted })
}

export function setRingtoneMuted(ringtoneMuted: boolean) {
  const current = callStore.get()
  callStore.set({ ...current, ringtoneMuted })
}

export function setCallAutoVad(autoVad: boolean) {
  const current = callStore.get()
  callStore.set({ ...current, autoVad })
}

export function setCallAudioLevel(audioLevel: number) {
  const current = callStore.get()
  if (Math.abs(current.audioLevel - audioLevel) < 0.02) return
  callStore.set({ ...current, audioLevel })
}

export function setCallError(error: string | null) {
  const current = callStore.get()
  callStore.set({ ...current, error })
}

export async function startCallEvents(): Promise<() => void> {
  const unlisten = await onCallEvent((event) => {
    applyCallSnapshot(event.call)
  })
  const connectedPlaces = new Set<PlaceId>()
  const syncConnected = () => {
    const nowConnected = new Set<PlaceId>()
    for (const entry of placesStore.get().places) {
      if (entry.status.kind === "connected") {
        nowConnected.add(entry.place)
        if (!connectedPlaces.has(entry.place)) {
          void syncActiveCall(entry.place)
          void refreshVoiceSettings(entry.place)
        }
      }
    }
    connectedPlaces.clear()
    for (const place of nowConnected) connectedPlaces.add(place)
  }
  syncConnected()
  const unsubPlaces = placesStore.subscribe(syncConnected)
  return () => {
    unlisten()
    unsubPlaces()
  }
}
