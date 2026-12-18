import { useEffect } from "react"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { persistedId } from "./chat-model"
import { chatsStore } from "./chat-store"
import type { MessageDto } from "./ipc"
import { botKey } from "./store"

import { base64ToBytes, bytesToBase64, Playback, startCapture, type Capture } from "./voice-audio"
import { hangupVoice, sendVoiceAudio, startVoice, voiceStatus, type VoiceEventDto, type VoiceStatus } from "./voice-ipc"

export type VoicePhase = "connecting" | "live" | "ended"

export type VoiceCall = {
  place: PlaceId
  bot: number
  phase: VoicePhase
  micMuted: boolean
  agentMuted: boolean
  speaking: boolean
  micLevel: number
  agentLevel: number
  heard: string
  said: string
  saidAfter: number
  fresh: boolean
  sent: boolean
  ownerLast: boolean
  tool: string | null
  error: string | null
}

export const voiceStatusStore = createStore<ReadonlyMap<PlaceId, VoiceStatus>>(new Map())
export const voiceCallStore = createStore<VoiceCall | null>(null)

type Session = { call: number | null; capture: Capture | null; playback: Playback; closed: boolean }

let session: Session | null = null

export async function loadVoiceStatus(place: PlaceId): Promise<VoiceStatus> {
  const status = await voiceStatus(place)
  rememberVoiceStatus(place, status)
  return status
}

export function rememberVoiceStatus(place: PlaceId, status: VoiceStatus) {
  const next = new Map(voiceStatusStore.get())
  next.set(place, status)
  voiceStatusStore.set(next)
}

export function useVoiceStatus(place: PlaceId, enabled = true): VoiceStatus | undefined {
  const status = voiceStatusStore.use((statuses) => statuses.get(place))
  useEffect(() => {
    if (enabled) loadVoiceStatus(place).catch(() => undefined)
  }, [place, enabled])
  return status
}

export function useVoiceCall(place: PlaceId, bot: number): VoiceCall | null {
  return voiceCallStore.use((call) => (call !== null && call.place === place && call.bot === bot ? call : null))
}

export function useVoicePhase(place: PlaceId, bot: number): VoicePhase | null {
  return voiceCallStore.use((call) => (call !== null && call.place === place && call.bot === bot ? call.phase : null))
}

export function voiceLevel(call: VoiceCall | null): number {
  if (call === null || call.phase !== "live") return 0
  if (call.speaking) return call.agentMuted ? 0 : call.agentLevel
  return call.micMuted ? 0 : call.micLevel
}

export function voiceLine(call: VoiceCall | null, messages: readonly MessageDto[]): string | null {
  if (call === null || call.phase === "ended" || call.said.trim() === "") return null
  const answered = messages.some((message) => message.role === "assistant" && message.kind === undefined && persistedId(message) > call.saidAfter)
  return answered ? null : call.said
}

export function useVoiceLine(place: PlaceId, bot: number, messages: readonly MessageDto[]): string | null {
  return voiceCallStore.use((call) => (call !== null && call.place === place && call.bot === bot ? voiceLine(call, messages) : null))
}

function latestMessageId(call: VoiceCall): number {
  const messages = chatsStore.get().get(botKey(call.place, call.bot))?.messages ?? []
  return messages.reduce((latest, message) => Math.max(latest, persistedId(message)), 0)
}

function update(change: (call: VoiceCall) => Partial<VoiceCall>) {
  const call = voiceCallStore.get()
  if (call !== null) voiceCallStore.set({ ...call, ...change(call) })
}

const DISPATCH_TOOLS = new Set(["send_to_agent", "stop_agent"])

function transcript(call: VoiceCall, speaker: "owner" | "agent", text: string): Partial<VoiceCall> {
  if (speaker === "owner") return { heard: call.heard === "" ? text.trimStart() : call.heard + text, ownerLast: true }
  return call.fresh
    ? { said: text.trimStart(), saidAfter: latestMessageId(call), fresh: false, ownerLast: false }
    : { said: call.said + text, ownerLast: false }
}

function handle(current: Session, event: VoiceEventDto) {
  if (current !== session) return
  switch (event.type) {
    case "connecting":
      update(() => ({ phase: "connecting" }))
      return
    case "live":
      update(() => ({ phase: "live" }))
      return
    case "audio": {
      const agentLevel = current.playback.play(base64ToBytes(event.pcm))
      update(() => ({ speaking: true, agentLevel, ownerLast: false }))
      return
    }
    case "transcript":
      update((call) => transcript(call, event.speaker, event.text))
      return
    case "interrupted":
      current.playback.interrupt()
      update(() => ({ fresh: true }))
      return
    case "turnComplete":
      update((call) => ({ heard: call.ownerLast ? call.heard : "", said: call.sent ? call.said : "", sent: false, fresh: true }))
      return
    case "tool":
      update((call) => ({
        tool: event.running ? event.name : null,
        heard: event.running && DISPATCH_TOOLS.has(event.name) ? "" : call.heard,
        sent: call.sent || (event.running && event.name === "send_to_agent"),
      }))
      return
    case "ended":
      finish(event.reason)
  }
}

function finish(reason: string | null) {
  const current = session
  session = null
  if (current === null || current.closed) return
  current.closed = true
  current.capture?.stop()
  current.playback.close()
  if (current.call !== null) hangupVoice(current.call).catch(() => undefined)
  if (reason === null) {
    voiceCallStore.set(null)
  } else {
    update(() => ({ phase: "ended", error: reason, speaking: false, micLevel: 0, agentLevel: 0, tool: null }))
  }
}

function describe(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Mango cannot use the microphone. Allow microphone access for Mango and try again."
  }
  return error instanceof Error ? error.message : String(error)
}

export function startVoiceMode(place: PlaceId, bot: number) {
  finish(null)
  const current: Session = {
    call: null,
    capture: null,
    closed: false,
    playback: new Playback(() => {
      if (current === session) update(() => ({ speaking: false, agentLevel: 0 }))
    }),
  }
  session = current
  voiceCallStore.set({
    place,
    bot,
    phase: "connecting",
    micMuted: false,
    agentMuted: false,
    speaking: false,
    micLevel: 0,
    agentLevel: 0,
    heard: "",
    said: "",
    saidAfter: 0,
    fresh: true,
    sent: false,
    ownerLast: false,
    tool: null,
    error: null,
  })
  void connect(current, place, bot)
}

async function connect(current: Session, place: PlaceId, bot: number) {
  try {
    const call = await startVoice(place, bot, (event) => {
      handle(current, event)
    })
    current.call = call
    if (current !== session) {
      await hangupVoice(call)
      return
    }
    const capture = await startCapture({
      muted: () => voiceCallStore.get()?.micMuted ?? true,
      onChunk: (pcm) => {
        sendVoiceAudio(call, bytesToBase64(pcm)).catch(() => undefined)
      },
      onLevel: (micLevel) => {
        if (current === session) update(() => ({ micLevel }))
      },
    })
    if (current !== session) {
      capture.stop()
      return
    }
    current.capture = capture
  } catch (error: unknown) {
    if (current === session) finish(describe(error))
  }
}

const holders = new Map<string, number>()

export function holdVoiceCall(place: PlaceId, bot: number): () => void {
  const key = `${place}:${String(bot)}`
  holders.set(key, (holders.get(key) ?? 0) + 1)
  return () => {
    holders.set(key, (holders.get(key) ?? 1) - 1)
    setTimeout(() => {
      const call = voiceCallStore.get()
      if ((holders.get(key) ?? 0) === 0 && call !== null && call.place === place && call.bot === bot) endVoiceMode()
    }, 0)
  }
}

export function endVoiceMode() {
  if (session === null) {
    voiceCallStore.set(null)
    return
  }
  finish(null)
}

export function toggleVoiceMic() {
  update((call) => ({ micMuted: !call.micMuted }))
}

export function toggleVoiceAgentAudio() {
  const muted = !(voiceCallStore.get()?.agentMuted ?? false)
  session?.playback.setMuted(muted)
  update(() => ({ agentMuted: muted }))
}
