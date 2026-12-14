import { createStore } from "@/lib/store"
import { report } from "@/lib/report"

import { IS_LIVE_HUD } from "./window"

import {
  closeHud,
  confirmLive,
  livePermissions,
  liveStatus,
  onLiveEvents,
  openHud,
  setLiveMode,
  startLive,
  startVoice,
  steerLive,
  stopLive,
  stopVoice,
  voiceModels,
  type LiveEvent,
  type LivePermissions,
  type LiveStateName,
  type LiveStatus,
  type Mode,
  type OverlayCommand,
  type Step,
  type VoiceModelStatus,
} from "./ipc"

export type InputMode = "voice" | "typing"
export type Annotation = Extract<OverlayCommand, { op: "annotate" }>

export type LiveView = {
  status: LiveStatus | null
  permissions: LivePermissions | null
  state: LiveStateName
  goal: string | null
  mode: Mode
  finalized: boolean
  detail: string | null
  steps: Step[]
  transcript: { text: string; final: boolean } | null
  say: string | null
  confirmation: { reason: string; actions: Record<string, unknown>[] } | null
  error: string | null
  annotations: Annotation[]
  level: number
  input: InputMode
  muted: boolean
  hudOpen: boolean
  voice: VoiceModelStatus[]
}

export const MAX_STEPS = 200

export const INITIAL_VIEW: LiveView = {
  status: null,
  permissions: null,
  state: "idle",
  goal: null,
  mode: "act",
  finalized: true,
  detail: null,
  steps: [],
  transcript: null,
  say: null,
  confirmation: null,
  error: null,
  annotations: [],
  level: 0,
  input: "typing",
  muted: false,
  hudOpen: false,
  voice: [],
}

export const liveStore = createStore<LiveView>(INITIAL_VIEW)

export const STATE_LABELS: Record<LiveStateName, string> = {
  idle: "Idle",
  listening: "Listening",
  seeing: "Seeing",
  thinking: "Thinking",
  acting: "Acting",
  settling: "Watching the screen",
  holding: "Waiting for you to finish",
  confirming: "Waiting for confirmation",
  paused: "Paused",
  paused_by_user: "Paused by mouse",
  done: "Done",
  error: "Error",
}

const ACTIVE: ReadonlySet<LiveStateName> = new Set(["seeing", "thinking", "acting", "settling", "holding", "confirming", "paused", "paused_by_user"])

export function isActive(state: LiveStateName): boolean {
  return ACTIVE.has(state)
}

export function reduce(view: LiveView, event: LiveEvent): LiveView {
  switch (event.type) {
    case "state":
      return {
        ...view,
        state: event.state,
        goal: event.goal,
        mode: event.mode,
        finalized: event.finalized,
        detail: event.detail,
        confirmation: event.state === "confirming" ? view.confirmation : null,
        error: event.state === "error" ? (event.detail ?? view.error) : view.error,
      }
    case "step":
      return { ...view, steps: [...view.steps, event.step].slice(-MAX_STEPS), error: null }
    case "overlay":
      return { ...view, annotations: applyOverlay(view.annotations, event.command) }
    case "transcript":
      return { ...view, transcript: { text: event.text, final: event.final } }
    case "confirmation":
      return { ...view, confirmation: { reason: event.reason, actions: event.actions } }
    case "say":
      return { ...view, say: event.text }
    case "error":
      return { ...view, error: event.message }
    case "voice-model":
      return { ...view, voice: [...view.voice.filter((known) => known.engine !== event.status.engine), event.status] }
    case "level":
      return { ...view, level: event.rms }
    case "hotkey":
      return view
  }
}

export function applyOverlay(annotations: Annotation[], command: OverlayCommand): Annotation[] {
  switch (command.op) {
    case "annotate":
      return [...annotations.filter((known) => known.id !== command.id), command]
    case "dismiss":
      return annotations.filter((known) => known.id !== command.id)
    case "clear":
    case "hide":
      return []
    default:
      return annotations
  }
}

export type Latency = { serverMs: number | null; totalMs: number | null; stepsPerSecond: number | null; model: string | null; escalated: boolean }

export function latency(steps: readonly Step[], window = 5): Latency {
  const recent = steps.filter((step) => !step.cancelled).slice(-window)
  if (recent.length === 0) return { serverMs: null, totalMs: null, stepsPerSecond: null, model: null, escalated: false }
  const average = (values: number[]) => (values.length === 0 ? null : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length))
  const totalMs = average(recent.map((step) => step.totalMs))
  const last = recent[recent.length - 1]
  return {
    serverMs: average(recent.flatMap((step) => (step.serverMs === null ? [] : [step.serverMs]))),
    totalMs,
    stepsPerSecond: totalMs === null || totalMs === 0 ? null : Math.round((10000 / totalMs)) / 10,
    model: last?.model ?? null,
    escalated: last?.escalated ?? false,
  }
}

function patch(change: Partial<LiveView>) {
  liveStore.set({ ...liveStore.get(), ...change })
}

export function receive(event: LiveEvent) {
  if (event.type === "hotkey") {
    if (!IS_LIVE_HUD) void toggleHud()
    return
  }
  liveStore.set(reduce(liveStore.get(), event))
}

export async function refreshLive(): Promise<void> {
  const status = await liveStatus()
  patch({ status, mode: liveStore.get().goal === null ? status.settings.mode : liveStore.get().mode })
  if (!status.available) return
  const [permissions, voice] = await Promise.all([livePermissions(), voiceModels()])
  patch({ permissions, voice })
}

export async function runText(text: string): Promise<void> {
  const trimmed = text.trim()
  if (trimmed === "") return
  const view = liveStore.get()
  patch({ error: null, say: null })
  try {
    if (view.goal !== null && isActive(view.state)) await steerLive(trimmed)
    else await startLive(trimmed, view.mode)
  } catch (failure) {
    patch({ error: String(failure) })
  }
}

export async function chooseMode(mode: Mode): Promise<void> {
  patch({ mode })
  if (liveStore.get().goal !== null) await setLiveMode(mode).catch(report)
}

export async function stopEverything(): Promise<void> {
  patch({ confirmation: null })
  await stopLive().catch(report)
}

export async function answer(approve: boolean): Promise<void> {
  patch({ confirmation: null })
  await confirmLive(approve).catch((failure: unknown) => {
    patch({ error: String(failure) })
  })
}

export async function setInput(input: InputMode): Promise<void> {
  patch({ input, error: null })
  try {
    if (input === "voice" && !liveStore.get().muted) await startVoice()
    else await stopVoice()
  } catch (failure) {
    patch({ input: "typing", error: String(failure) })
  }
}

export async function toggleInput(): Promise<void> {
  await setInput(liveStore.get().input === "voice" ? "typing" : "voice")
}

export async function toggleMute(): Promise<void> {
  const muted = !liveStore.get().muted
  patch({ muted })
  if (liveStore.get().input !== "voice") return
  try {
    if (muted) await stopVoice()
    else await startVoice()
  } catch (failure) {
    patch({ error: String(failure) })
  }
}

export async function toggleHud(): Promise<void> {
  const open = !liveStore.get().hudOpen
  patch({ hudOpen: open })
  try {
    if (open) await openHud()
    else await closeHud()
  } catch (failure) {
    patch({ hudOpen: !open, error: String(failure) })
  }
}

export function escapeWatcher(windowMs = 1000) {
  let last = -Infinity
  return (now: number): boolean => {
    if (now - last <= windowMs) {
      last = -Infinity
      return true
    }
    last = now
    return false
  }
}

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
}

export function installLiveKeys(): () => void {
  const doubleEscape = escapeWatcher()
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !typingTarget(event.target)) {
      if (doubleEscape(event.timeStamp) && isActive(liveStore.get().state)) {
        event.preventDefault()
        void stopEverything()
      }
      return
    }
    if (event.key.toLowerCase() === "d" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault()
      void toggleInput()
    }
  }
  window.addEventListener("keydown", onKeyDown)
  return () => {
    window.removeEventListener("keydown", onKeyDown)
  }
}

let started: Promise<() => void> | null = null

export function startLiveControl(): Promise<() => void> {
  started ??= onLiveEvents(receive)
  return started
}

export function openLiveControl(): void {
  void startLiveControl()
  refreshLive().catch((failure: unknown) => {
    patch({ error: String(failure) })
  })
}
