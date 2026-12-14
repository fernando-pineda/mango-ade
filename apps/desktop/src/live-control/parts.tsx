import {
  RiCheckLine,
  RiCloseLine,
  RiErrorWarningLine,
  RiMicLine,
  RiMicOffLine,
  RiShieldCheckLine,
} from "@remixicon/react"

import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { cx } from "@/utils/cx"

import { dismissAnnotation, type LiveStateName, type Step } from "./ipc"
import { STATE_LABELS, answer, latency, liveStore, toggleMute, type Annotation } from "./store"

const STATE_COLORS: Record<LiveStateName, ChipColor> = {
  idle: "neutral",
  listening: "cyan",
  seeing: "blue",
  thinking: "purple",
  acting: "orange",
  settling: "blue",
  holding: "yellow",
  confirming: "rose",
  paused: "gray",
  paused_by_user: "yellow",
  done: "lime",
  error: "rose",
}

export function StateBadge({ state }: { state: LiveStateName }) {
  return (
    <Chip color={STATE_COLORS[state]} data-live-state={state} variant="subtle">
      {STATE_LABELS[state]}
    </Chip>
  )
}

export function ms(value: number | null): string {
  return value === null ? "–" : `${String(Math.round(value))} ms`
}

export function LatencyBadge({ steps, compact = false }: { steps: readonly Step[]; compact?: boolean }) {
  const numbers = latency(steps)
  return (
    <span className="inline-flex items-center gap-1.5 text-caption-1-medium whitespace-nowrap text-text-secondary tabular-nums" data-live-latency="">
      <span title="Cerebras server time">{ms(numbers.serverMs)}</span>
      <span aria-hidden className="text-text-tertiary">/</span>
      <span title="Whole step">{ms(numbers.totalMs)}</span>
      {compact || numbers.stepsPerSecond === null ? null : <span className="text-text-tertiary">· {numbers.stepsPerSecond} steps/s</span>}
    </span>
  )
}

export function Waveform({ level, active, bars = 5 }: { level: number; active: boolean; bars?: number }) {
  return (
    <span aria-hidden className="inline-flex h-4 items-center gap-[2px]" data-live-waveform="">
      {Array.from({ length: bars }, (_, index) => {
        const weight = 1 - Math.abs(index - (bars - 1) / 2) / bars
        const height = active ? Math.max(0.18, Math.min(1, level * 1.6 * weight + 0.12)) : 0.18
        return (
          <span
            key={index}
            className={cx("w-[3px] rounded-full transition-[height] duration-75", active ? "bg-button-primary" : "bg-foreground-icon-quaternary")}
            style={{ height: `${String(Math.round(height * 16))}px` }}
          />
        )
      })}
    </span>
  )
}

export function MuteButton() {
  const muted = liveStore.use((view) => view.muted)
  return (
    <Button
      aria-label={muted ? "Unmute microphone" : "Mute microphone"}
      aria-pressed={muted}
      iconOnly
      leadingIcon={muted ? RiMicOffLine : RiMicLine}
      size="small"
      variant="quiet"
      onClick={() => {
        void toggleMute()
      }}
    />
  )
}

export function ConfirmationCard({ compact = false }: { compact?: boolean }) {
  const confirmation = liveStore.use((view) => view.confirmation)
  if (confirmation === null) return null
  return (
    <div
      className={cx("flex flex-col gap-3 rounded-2xl border border-border-button-default bg-background-primary-default p-4 shadow-xs", compact && "gap-2 p-2.5")}
      data-live-confirmation=""
      role="alertdialog"
      aria-label="Confirm a sensitive action"
    >
      <div className="flex items-start gap-2">
        <RiShieldCheckLine aria-hidden className="mt-0.5 size-5 shrink-0 text-status-orange-text" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-body-medium text-text-primary">Safety guard</span>
          <span className="text-body-2-regular break-words text-text-secondary">{confirmation.reason}</span>
        </div>
      </div>
      {compact ? null : (
        <ul className="flex flex-col gap-1 ps-7">
          {confirmation.actions.map((action, index) => (
            <li key={index} className="truncate font-mono text-caption-1-regular text-text-secondary">
              {JSON.stringify(action)}
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        <Button
          leadingIcon={RiCloseLine}
          size="small"
          variant="secondary"
          onClick={() => {
            void answer(false)
          }}
        >
          Reject
        </Button>
        <Button
          leadingIcon={RiCheckLine}
          size="small"
          onClick={() => {
            void answer(true)
          }}
        >
          Confirm
        </Button>
      </div>
    </div>
  )
}

export function ErrorLine() {
  const error = liveStore.use((view) => view.error)
  if (error === null) return null
  return (
    <p className="flex items-start gap-1.5 text-body-2-regular break-words text-text-destructive" role="alert">
      <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
      {error}
    </p>
  )
}

export function AnnotationList({ annotations }: { annotations: readonly Annotation[] }) {
  if (annotations.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5" data-live-annotations="">
      {annotations.map((annotation) => (
        <li
          key={annotation.id}
          className="inline-flex items-center gap-1 rounded-full border border-separator-border bg-background-secondary-default py-1 ps-2.5 pe-1 text-caption-1-medium text-text-secondary"
        >
          <span className="capitalize">{annotation.kind}</span>
          {annotation.label ? <span className="max-w-48 truncate text-text-primary">{annotation.label}</span> : null}
          <button
            aria-label={`Dismiss ${annotation.kind}`}
            className="flex size-5 cursor-pointer items-center justify-center rounded-full text-foreground-icon-tertiary outline-none hover:bg-background-tertiary-hover hover:text-foreground-icon-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            type="button"
            onClick={() => {
              void dismissAnnotation(annotation.id)
            }}
          >
            <RiCloseLine aria-hidden className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}
