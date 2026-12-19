import { createStore } from "@/lib/store"
import { report } from "@/lib/report"

import {
  livePermissions,
  liveStatus,
  onLiveEvents,
  setLiveEnabled,
  voiceModels,
  type LiveEvent,
  type LivePermissions,
  type LiveStateName,
  type LiveStatus,
  type VoiceModelStatus,
} from "./ipc"

export type LiveView = {
  status: LiveStatus | null
  permissions: LivePermissions | null
  state: LiveStateName
  detail: string | null
  error: string | null
  voice: VoiceModelStatus[]
  enabled: boolean
  pending: boolean
  level: number
}

export const INITIAL_VIEW: LiveView = {
  status: null,
  permissions: null,
  state: "idle",
  detail: null,
  error: null,
  voice: [],
  enabled: false,
  pending: false,
  level: 0,
}

export const liveStore = createStore<LiveView>(INITIAL_VIEW)


export function reduce(view: LiveView, event: LiveEvent): LiveView {
  switch (event.type) {
    case "state":
      return { ...view, state: event.state, detail: event.detail }
    case "error":
      return { ...view, error: event.message }
    case "voice-model":
      return { ...view, voice: [...new Map([...view.voice, event.status].map((known) => [known.engine, known])).values()] }
    case "enabled":
      return { ...view, enabled: event.enabled, state: event.enabled ? view.state : "idle", detail: event.enabled ? view.detail : null, level: event.enabled ? view.level : 0 }
    case "level":
      return { ...view, level: event.rms }
    case "hotkey":
      return view
  }
}

function patch(change: Partial<LiveView>) {
  liveStore.set({ ...liveStore.get(), ...change })
}

export function receive(event: LiveEvent) {
  if (event.type === "hotkey") {
    void toggleLive()
    return
  }
  liveStore.set(reduce(liveStore.get(), event))
}

export async function refreshPermissions(): Promise<void> {
  if (liveStore.get().status?.available !== true) return
  patch({ permissions: await livePermissions() })
}

export async function refreshLive(): Promise<void> {
  const status = await liveStatus()
  patch({ status, enabled: status.enabled })
  if (!status.available) return
  const [permissions, voice] = await Promise.all([livePermissions(), voiceModels()])
  patch({ permissions, voice })
}

export async function toggleLive(): Promise<void> {
  const current = liveStore.get()
  if (current.pending) return
  patch({ pending: true, error: null })
  try {
    patch({ enabled: await setLiveEnabled(!current.enabled), pending: false, detail: null })
  } catch (failure) {
    patch({ enabled: false, pending: false, detail: null, error: String(failure) })
  }
}

let started: Promise<() => void> | null = null

export function startLiveControl(): Promise<() => void> {
  started ??= onLiveEvents(receive)
  return started
}

export function openLiveControl(): void {
  void startLiveControl()
  refreshLive().catch(report)
}
