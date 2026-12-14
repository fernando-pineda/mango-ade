import {
  RiCursorLine,
  RiKeyboardLine,
  RiMicLine,
  RiPauseLine,
  RiPictureInPicture2Line,
  RiPlayLine,
  RiSendPlane2Line,
  RiStopFill,
} from "@remixicon/react"
import { useEffect, useState } from "react"

import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { report } from "@/lib/report"
import { LIVE_SHORTCUT } from "@/shortcuts"
import { cx } from "@/utils/cx"

import { pauseLive, resumeLive, type Mode, type Step } from "./ipc"
import { AnnotationList, ConfirmationCard, ErrorLine, LatencyBadge, MuteButton, StateBadge, Waveform, ms } from "./parts"
import { PermissionsChecklist } from "./permissions"
import { chooseMode, installLiveKeys, isActive, latency, liveStore, runText, setInput, openLiveControl, stopEverything, toggleHud } from "./store"

const OUTCOME_COLORS: Partial<Record<string, ChipColor>> = {
  executed: "lime",
  skipped_guide: "neutral",
  held: "yellow",
  confirm: "rose",
  cancelled: "gray",
  failed: "rose",
  not_attempted: "gray",
}

export function ModeSwitch({ className }: { className?: string }) {
  const mode = liveStore.use((view) => view.mode)
  return (
    <SegmentedControl
      aria-label="Live Control mode"
      className={className}
      selectedKeys={[mode]}
      onSelectionChange={(keys) => {
        const next = (["act", "guide"] as const).find((key) => keys.has(key))
        if (next) void chooseMode(next satisfies Mode)
      }}
    >
      <SegmentedControlItem id="act">Act</SegmentedControlItem>
      <SegmentedControlItem id="guide">Guide</SegmentedControlItem>
    </SegmentedControl>
  )
}

export function CommandBar({ autoFocus = false }: { autoFocus?: boolean }) {
  const [text, setText] = useState("")
  const view = liveStore.use((current) => current)
  const active = isActive(view.state)
  const voice = view.input === "voice"
  const submit = () => {
    const value = text
    setText("")
    void runText(value)
  }
  return (
    <div className="flex flex-col gap-2 rounded-3xl border border-separator-border bg-background-primary-default p-2 shadow-xs" data-live-command-bar="">
      <div className="flex items-center gap-2">
        <Button
          aria-label={voice ? "Switch to typing" : "Talk to Live Control"}
          aria-pressed={voice}
          className={cx(voice && "ring-2 ring-border-focus-ring")}
          iconOnly
          leadingIcon={voice ? RiMicLine : RiKeyboardLine}
          variant={voice ? "primary" : "secondary"}
          onClick={() => {
            void setInput(voice ? "typing" : "voice")
          }}
        />
        {voice ? <Waveform active={!view.muted} level={view.level} /> : null}
        <input
          aria-label={active ? "Steer Live Control" : "Tell Live Control what to do"}
          autoFocus={autoFocus}
          className="min-w-0 flex-1 bg-transparent px-2 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder"
          placeholder={active ? "Steer: say or type what to change" : voice ? "Speak, or type a goal" : "What should I do on your screen?"}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
        />
        {voice ? <MuteButton /> : null}
        <Button aria-label={active ? "Steer" : "Start"} iconOnly disabled={text.trim() === ""} leadingIcon={RiSendPlane2Line} size="small" variant="quiet" onClick={submit} />
        {active ? (
          <Button
            className="shrink-0"
            data-live-stop=""
            leadingIcon={RiStopFill}
            variant="danger"
            onClick={() => {
              void stopEverything()
            }}
          >
            Stop (Esc)
          </Button>
        ) : null}
      </div>
      {view.transcript !== null && voice ? (
        <p className={cx("px-2 text-body-2-regular break-words", view.transcript.final ? "text-text-primary" : "text-text-secondary italic")} data-live-transcript="">
          {view.transcript.text}
        </p>
      ) : null}
    </div>
  )
}

function TelemetryStrip() {
  const view = liveStore.use((current) => current)
  const numbers = latency(view.steps)
  const app = view.steps[view.steps.length - 1]?.app
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-live-telemetry="">
      <StateBadge state={view.state} />
      <LatencyBadge steps={view.steps} />
      {numbers.model ? (
        <Chip color={numbers.escalated ? "purple" : "soft"} variant="caption">
          {numbers.model}
          {numbers.escalated ? " · escalated" : ""}
        </Chip>
      ) : null}
      {app ? <span className="truncate text-caption-1-medium text-text-tertiary">{app}</span> : null}
      {view.state === "paused" || view.state === "paused_by_user" ? (
        <Button
          leadingIcon={RiPlayLine}
          size="small"
          variant="secondary"
          onClick={() => {
            void resumeLive().catch(report)
          }}
        >
          Resume
        </Button>
      ) : isActive(view.state) ? (
        <Button
          leadingIcon={RiPauseLine}
          size="small"
          variant="quiet"
          onClick={() => {
            void pauseLive().catch(report)
          }}
        >
          Pause
        </Button>
      ) : null}
    </div>
  )
}

function StepRow({ step }: { step: Step }) {
  return (
    <li className="flex flex-col gap-2 border-b border-separator-border py-3 last:border-b-0" data-live-step={step.step}>
      <div className="flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-background-tertiary-default text-caption-1-medium text-text-secondary tabular-nums">
          {step.step}
        </span>
        <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{step.summary ?? step.goal}</span>
        {step.cancelled ? (
          <Chip color="gray" variant="caption">
            interrupted
          </Chip>
        ) : null}
        {step.escalated ? (
          <Chip color="purple" variant="caption">
            {step.model}
          </Chip>
        ) : null}
      </div>
      {step.actions.length > 0 ? (
        <ul className="flex flex-col gap-1 ps-8">
          {step.actions.map((action, index) => (
            <li key={index} className="flex items-center gap-2 text-body-2-regular text-text-secondary">
              <RiCursorLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
              <span className="min-w-0 flex-1 truncate">{action.detail}</span>
              <Chip color={OUTCOME_COLORS[action.outcome] ?? "neutral"} variant="caption">
                {action.outcome.replace("_", " ")}
              </Chip>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-x-3 ps-8 text-caption-1-regular text-text-tertiary tabular-nums">
        <span>capture {ms(step.captureMs)}</span>
        <span>ax {ms(step.axMs)}</span>
        <span>inference {ms(step.inferenceMs)}</span>
        <span>server {ms(step.serverMs)}</span>
        <span>exec {ms(step.execMs)}</span>
        <span>settle {ms(step.settleMs)}</span>
        <span className="text-text-secondary">total {ms(step.totalMs)}</span>
        {step.overlayAnnotations > 0 ? <span>{step.overlayAnnotations} annotations</span> : null}
        {step.framesSent > 1 ? <span>{step.framesSent} frames</span> : null}
      </div>
    </li>
  )
}

function Timeline() {
  const steps = liveStore.use((view) => view.steps)
  const say = liveStore.use((view) => view.say)
  if (steps.length === 0 && say === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center" data-live-empty="">
        <RiCursorLine aria-hidden className="size-8 text-foreground-icon-tertiary" />
        <p className="text-body-medium text-text-primary">Live Control works on this computer.</p>
        <p className="max-w-md text-body-2-regular text-text-secondary">
          Say or type a goal. Act mode uses the mouse and keyboard; Guide mode points at things on screen so you can do them yourself.
        </p>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {say ? <p className="rounded-2xl bg-background-tertiary-default px-3 py-2 text-body-regular text-text-primary">{say}</p> : null}
      <ol className="flex flex-col" data-live-timeline="">
        {[...steps].reverse().map((step) => (
          <StepRow key={`${String(step.step)}-${step.goal}-${String(step.totalMs)}`} step={step} />
        ))}
      </ol>
    </div>
  )
}

export function LiveControlView() {
  const goal = liveStore.use((view) => view.goal)
  const annotations = liveStore.use((view) => view.annotations)
  const status = liveStore.use((view) => view.status)
  useEffect(() => {
    openLiveControl()
    return installLiveKeys()
  }, [])
  return (
    <div className="flex h-full min-h-0 flex-col" data-screen="live-control">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-separator-border px-5 py-3" data-tauri-drag-region>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="text-title-3-medium text-text-primary">Live Control</h1>
          <p className="truncate text-body-2-regular text-text-secondary">{goal ?? `Your computer, driven at the speed of speech · ${LIVE_SHORTCUT}`}</p>
        </div>
        <ModeSwitch />
        <Button
          leadingIcon={RiPictureInPicture2Line}
          size="small"
          variant="secondary"
          onClick={() => {
            void toggleHud()
          }}
        >
          Floating HUD
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {status && !status.available ? (
          <p className="rounded-2xl bg-status-yellow-background px-3 py-2 text-body-2-regular text-status-yellow-text" role="status">
            {status.reason}
          </p>
        ) : null}
        <PermissionsChecklist />
        <TelemetryStrip />
        <ConfirmationCard />
        <AnnotationList annotations={annotations} />
        <Timeline />
      </div>
      <div className="shrink-0 px-5 pt-2 pb-4">
        <ErrorLine />
        <CommandBar autoFocus />
      </div>
    </div>
  )
}

export default LiveControlView
