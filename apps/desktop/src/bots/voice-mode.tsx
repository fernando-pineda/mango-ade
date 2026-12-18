import {
  RiCloseLine,
  RiMicLine,
  RiMicOffLine,
  RiSettings3Line,
  RiVoiceprintLine,
  RiVolumeMuteLine,
  RiVolumeUpLine,
} from "@remixicon/react"
import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/base/hover-card/hover-card"
import { PromptInputButton } from "@/components/ai-elements/prompt-input"
import type { PlaceId } from "@/lib/ipc"
import { settingsSectionStore, viewStore } from "@/state/view"
import { cx } from "@/utils/cx"

import type { VoiceStatus } from "./voice-ipc"
import {
  endVoiceMode,
  startVoiceMode,
  toggleVoiceAgentAudio,
  toggleVoiceMic,
  useVoiceCall,
  holdVoiceCall,
  useVoiceStatus,
  type VoiceCall,
} from "./voice-store"

export function openVoiceSettings() {
  settingsSectionStore.set("voice")
  viewStore.set("settings")
}

function unavailable(status: VoiceStatus | undefined, agent: string): { title: string; description: string } {
  if (status === undefined) {
    return {
      title: "Voice Mode is not ready",
      description: `Mango has not heard back from the machine that runs ${agent} yet. Check Settings, Voice Mode.`,
    }
  }
  if (!status.supported) {
    return {
      title: "Voice Mode needs a newer Mango",
      description: `Update Mango on the machine that runs ${agent} to talk with it.`,
    }
  }
  return {
    title: "Voice Mode needs a Gemini API key",
    description: `Add your Gemini API key in Settings, Voice Mode, to talk with ${agent} out loud.`,
  }
}

export function VoiceModeButton({
  place,
  bot,
  agent,
  disabled = false,
  className,
}: {
  place: PlaceId
  bot: number
  agent: string
  disabled?: boolean
  className?: string
}) {
  const status = useVoiceStatus(place, !disabled)
  const call = useVoiceCall(place, bot)
  const ready = status?.supported === true && status.configured
  const active = call !== null && call.phase !== "ended"
  if (ready || active) {
    const label = active ? "End Voice Mode" : `Talk with ${agent} in Voice Mode`
    return (
      <PromptInputButton
        active={active}
        aria-label={label}
        aria-pressed={active}
        className={cx("rounded-full", className)}
        data-voice-mode="ready"
        disabled={disabled}
        title={label}
        onClick={() => {
          if (active) endVoiceMode()
          else startVoiceMode(place, bot)
        }}
      >
        <RiVoiceprintLine size={18} />
      </PromptInputButton>
    )
  }
  return <UnavailableVoiceButton agent={agent} className={className} disabled={disabled} status={status} />
}

function UnavailableVoiceButton({
  agent,
  status,
  disabled,
  className,
}: {
  agent: string
  status: VoiceStatus | undefined
  disabled: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const hint = unavailable(status, agent)
  return (
    <HoverCard open={open && !disabled} onOpenChange={setOpen}>
      <HoverCardTrigger
        closeDelay={150}
        delay={150}
        render={
          <PromptInputButton
            aria-disabled
            aria-label={hint.title}
            className={cx("rounded-full", className)}
            data-voice-mode="unavailable"
            disabled={disabled}
            onClick={() => {
              setOpen(true)
            }}
          />
        }
      >
        <RiVoiceprintLine size={18} />
      </HoverCardTrigger>
      <HoverCardContent className="w-72" side="top">
        <div className="flex flex-col gap-3" data-voice-mode-hint="">
          <div className="flex flex-col gap-0.5">
            <p className="text-body-medium text-text-primary">{hint.title}</p>
            <p className="text-body-2-regular text-text-secondary">{hint.description}</p>
          </div>
          {status === undefined || status.supported ? (
            <div className="flex justify-end">
              <Button
                data-voice-open-settings=""
                leadingIcon={RiSettings3Line}
                size="small"
                variant="secondary"
                onClick={() => {
                  setOpen(false)
                  openVoiceSettings()
                }}
              >
                Open Settings
              </Button>
            </div>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

const TOOL_LABELS: Record<string, (agent: string) => string> = {
  send_to_agent: (agent) => `Passing it to ${agent}`,
  check_agent_status: (agent) => `Checking on ${agent}`,
  stop_agent: (agent) => `Stopping ${agent}`,
  read_recent_messages: () => "Reading the chat",
}

function headline(call: VoiceCall, agent: string): string {
  if (call.phase === "ended") return "Voice Mode ended"
  if (call.phase === "connecting") return "Connecting to Gemini Live…"
  if (call.tool !== null) return (TOOL_LABELS[call.tool] ?? (() => "Working…"))(agent)
  if (call.speaking) return "Speaking"
  return call.micMuted ? "Microphone muted" : "Listening"
}

function preview(call: VoiceCall): string {
  if (call.phase === "ended") return call.error ?? ""
  const text = call.lastSpeaker === "owner" ? call.owner : call.agent
  return text === "" ? "Say something to start." : text
}

function Orb({ call }: { call: VoiceCall }) {
  const value = call.speaking ? call.agentLevel : call.micLevel
  const scale = 1 + Math.min(value, 1) * 0.25
  return (
    <span aria-hidden className="relative flex size-9 shrink-0 items-center justify-center" data-voice-orb="">
      <span
        className={cx(
          "absolute inset-0 rounded-full transition-transform duration-100 ease-out",
          call.phase === "ended"
            ? "bg-background-tertiary-default"
            : call.phase === "connecting"
              ? "animate-pulse bg-accent-500/25"
              : "bg-accent-500/25",
        )}
        style={{ transform: `scale(${String(scale)})` }}
      />
      <span
        className={cx(
          "relative size-4 rounded-full",
          call.phase === "ended" ? "bg-foreground-icon-tertiary" : "bg-accent-500",
        )}
      />
    </span>
  )
}

export function VoiceModeBar({
  place,
  bot,
  agent,
  className,
}: {
  place: PlaceId
  bot: number
  agent: string
  className?: string
}) {
  const call = useVoiceCall(place, bot)
  useEffect(() => holdVoiceCall(place, bot), [place, bot])
  if (call === null) return null
  const ended = call.phase === "ended"
  return (
    <div
      aria-label={`Voice Mode with ${agent}`}
      className={cx(
        "flex items-center gap-3 rounded-2xl border border-separator-border bg-background-primary-default py-2 ps-2.5 pe-2 shadow-xs",
        className,
      )}
      data-voice-bar=""
      data-voice-phase={call.phase}
      role="region"
    >
      <Orb call={call} />
      <div className="flex min-w-0 flex-1 flex-col" aria-live="polite">
        <p className="truncate text-body-2-medium text-text-primary">{headline(call, agent)}</p>
        <p className={cx("truncate text-caption-1-regular", ended ? "text-text-destructive" : "text-text-secondary")} data-voice-transcript="">
          {preview(call)}
        </p>
      </div>
      {ended ? (
        <Button
          iconOnly
          aria-label="Dismiss"
          leadingIcon={RiCloseLine}
          size="small"
          variant="quiet"
          onClick={endVoiceMode}
        />
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            iconOnly
            aria-label={call.micMuted ? "Unmute microphone" : "Mute microphone"}
            aria-pressed={call.micMuted}
            data-voice-mic=""
            leadingIcon={call.micMuted ? RiMicOffLine : RiMicLine}
            size="small"
            variant="quiet"
            onClick={toggleVoiceMic}
          />
          <Button
            iconOnly
            aria-label={call.agentMuted ? `Unmute ${agent}` : `Mute ${agent}`}
            aria-pressed={call.agentMuted}
            data-voice-speaker=""
            leadingIcon={call.agentMuted ? RiVolumeMuteLine : RiVolumeUpLine}
            size="small"
            variant="quiet"
            onClick={toggleVoiceAgentAudio}
          />
          <Button data-voice-end="" size="small" variant="danger" onClick={endVoiceMode}>
            End
          </Button>
        </div>
      )}
    </div>
  )
}
