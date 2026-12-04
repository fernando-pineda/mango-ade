import { useEffect, useState, type CSSProperties } from "react"
import { Icon, Kbd, Spinner, StatusDot, Text, Waveform } from "rift-ds"

import { onDictationState, type DictationEvent, type DictationPhase } from "@/dictation/ipc"

const BAR_WEIGHTS = [0.35, 0.58, 0.82, 0.96, 1.0, 0.92, 0.78, 0.54, 0.32] as const

const LOCKED_WAVE = { "--ds-waveform-color": "var(--color-status-warning-icon)" } as CSSProperties

const IDLE_EVENT: DictationEvent = {
  phase: "idle",
  level: 0,
  text: null,
  error: null,
  autoPasted: false,
}

function WaveformBars({ level, locked }: { level: number; locked: boolean }) {
  const clamped = Math.max(0, Math.min(1, level))
  const levels = BAR_WEIGHTS.map((weight) => {
    const dynamic = Math.max(0.18, Math.min(1, 0.16 + clamped * weight * 0.95))
    return (4 + dynamic * 14) / 18
  })
  return (
    <Waveform
      aria-hidden="true"
      data-waveform=""
      levels={levels}
      size="compact"
      style={locked ? LOCKED_WAVE : undefined}
    />
  )
}

export function DictationOverlayPill({ state }: { state: DictationEvent }) {
  if (state.phase === "idle") return null

  return (
    <div
      className="inline-flex h-10 max-w-[236px] items-center gap-2.5 rounded-full border border-(--color-bg-container-border) bg-(--color-bg-page-primary) px-3.5 shadow-(--shadow-floating) select-none"
      data-dictation-overlay=""
      data-phase={state.phase}
      role="status"
    >
      {state.phase === "listening" ? (
        <>
          <StatusDot decorative pulse size="xs" variant="error" />
          <WaveformBars level={state.level} locked={false} />
        </>
      ) : null}

      {state.phase === "locked" ? (
        <>
          <Text as="span" className="flex shrink-0" tone="warning">
            <Icon name="lock" size="500" tone="inherit" />
          </Text>
          <WaveformBars level={state.level} locked />
          <Kbd size="compact">Esc</Kbd>
        </>
      ) : null}

      {state.phase === "transcribing" ? (
        <>
          <Text as="span" className="flex shrink-0" tone="warning">
            <Spinner size="sm" tone="inherit" />
          </Text>
          <Text as="span" tier="paragraph-sm" truncate weight="emphasis">
            Transcribing…
          </Text>
        </>
      ) : null}

      {state.phase === "pasted" ? (
        <>
          <Text as="span" className="flex shrink-0" tone="positive">
            <Icon name="check" size="500" tone="inherit" />
          </Text>
          <Text as="span" tier="paragraph-sm" truncate weight="emphasis">
            {state.autoPasted ? "Pasted" : "Copied"}
          </Text>
        </>
      ) : null}

      {state.phase === "error" ? (
        <>
          <Text as="span" className="flex shrink-0" tone="error">
            <Icon name="warning" size="500" tone="inherit" />
          </Text>
          <Text as="span" tier="paragraph-sm" tone="error" truncate weight="emphasis">
            {state.error ?? "Dictation failed"}
          </Text>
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
