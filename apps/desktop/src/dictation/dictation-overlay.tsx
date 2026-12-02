import { useEffect, useState } from "react"

import { CheckIcon } from "@/components/animate-ui/icons/check"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { onDictationState, type DictationEvent, type DictationPhase } from "@/dictation/ipc"
import { cn } from "@/lib/utils"

const BAR_WEIGHTS = [0.35, 0.58, 0.82, 0.96, 1.0, 0.92, 0.78, 0.54, 0.32] as const

const IDLE_EVENT: DictationEvent = {
  phase: "idle",
  level: 0,
  text: null,
  error: null,
  autoPasted: false,
}

function LockMark() {
  return (
    <svg
      aria-hidden="true"
      className="size-3.5 shrink-0 text-amber-400"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
    >
      <rect height="11" rx="2" width="18" x="3" y="11" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  )
}

function WaveformBars({ level, locked }: { level: number; locked: boolean }) {
  const clamped = Math.max(0, Math.min(1, level))
  return (
    <div aria-hidden="true" className="flex h-5 items-center gap-[3px]" data-waveform="">
      {BAR_WEIGHTS.map((weight, index) => {
        const dynamic = Math.max(0.18, Math.min(1, 0.16 + clamped * weight * 0.95))
        const heightPx = Math.round(4 + dynamic * 14)
        return (
          <span
            key={index}
            className={cn(
              "w-[3px] rounded-full transition-[height] duration-75",
              locked ? "bg-amber-300" : "bg-white/90",
            )}
            style={{ height: `${String(heightPx)}px` }}
          />
        )
      })}
    </div>
  )
}

export function DictationOverlayPill({ state }: { state: DictationEvent }) {
  if (state.phase === "idle") return null

  return (
    <div
      className="inline-flex h-10 max-w-[236px] items-center gap-2.5 rounded-full border border-white/15 bg-neutral-950/92 px-3.5 text-[12px] font-medium text-white shadow-[0_8px_30px_rgba(0,0,0,0.45)] backdrop-blur-xl select-none"
      data-dictation-overlay=""
      data-phase={state.phase}
      role="status"
    >
      {state.phase === "listening" ? (
        <>
          <span className="relative flex size-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-rose-500" />
          </span>
          <WaveformBars level={state.level} locked={false} />
        </>
      ) : null}

      {state.phase === "locked" ? (
        <>
          <LockMark />
          <WaveformBars level={state.level} locked />
          <kbd className="rounded border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/70">
            Esc
          </kbd>
        </>
      ) : null}

      {state.phase === "transcribing" ? (
        <>
          <LoaderIcon animate className="shrink-0 text-amber-300" loop size={14} />
          <span className="truncate text-white/90">Transcribing…</span>
        </>
      ) : null}

      {state.phase === "pasted" ? (
        <>
          <CheckIcon className="shrink-0 text-emerald-400" size={14} />
          <span className="truncate text-white/95">{state.autoPasted ? "Pasted" : "Copied"}</span>
        </>
      ) : null}

      {state.phase === "error" ? (
        <>
          <TriangleAlertIcon className="shrink-0 text-rose-400" size={14} />
          <span className="truncate text-rose-200">{state.error ?? "Dictation failed"}</span>
        </>
      ) : null}
    </div>
  )
}

function previewStateFromSearch(search: string): DictationEvent | null {
  const params = new URLSearchParams(search)
  const preview = params.get("preview") as DictationPhase | null
  if (!preview) return null
  switch (preview) {
    case "listening":
      return { phase: "listening", level: 0.68, text: null, error: null, autoPasted: false }
    case "locked":
      return { phase: "locked", level: 0.74, text: null, error: null, autoPasted: false }
    case "transcribing":
      return { phase: "transcribing", level: 0, text: null, error: null, autoPasted: false }
    case "pasted":
      return { phase: "pasted", level: 0, text: "Ship the release today.", error: null, autoPasted: true }
    case "error":
      return { phase: "error", level: 0, text: null, error: "Microphone access denied", autoPasted: false }
    default:
      return null
  }
}

export function isDictationOverlayWindow(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): boolean {
  return new URLSearchParams(search).get("window") === "dictation-overlay"
}

export function DictationOverlayWindow() {
  const preview = typeof window === "undefined" ? null : previewStateFromSearch(window.location.search)
  const [state, setState] = useState<DictationEvent>(preview ?? IDLE_EVENT)

  useEffect(() => {
    if (preview) return
    let active = true
    let unlisten: (() => void) | null = null
    onDictationState((next) => {
      if (active) setState(next)
    })
      .then((fn) => {
        if (active) unlisten = fn
        else fn()
      })
      .catch((error: unknown) => {
        console.error(error)
      })
    return () => {
      active = false
      unlisten?.()
    }
  }, [preview])

  return (
    <div className="flex h-full w-full items-center justify-center bg-transparent">
      <DictationOverlayPill state={state} />
    </div>
  )
}
