import {
  RiCloseLine,
  RiMicLine,
  RiMicOffLine,
  RiSettings3Line,
  RiStopFill,
  RiVoiceprintLine,
  RiVolumeMuteLine,
  RiVolumeUpLine,
} from "@remixicon/react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { ComposerLoader } from "@/components/application/composer-loader/composer-loader"

import { Button } from "@/components/base/buttons/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/base/hover-card/hover-card"
import { PromptInputButton } from "@/components/ai-elements/prompt-input"
import type { PlaceId } from "@/lib/ipc"
import { settingsSectionStore, viewStore } from "@/state/view"
import { cx } from "@/utils/cx"

import { AssistantParts } from "./chat-parts"
import type { VoiceStatus } from "./voice-ipc"
import {
  endVoiceMode,
  holdVoiceCall,
  startVoiceMode,
  toggleVoiceAgentAudio,
  toggleVoiceMic,
  useVoiceCall,
  useVoicePhase,
  useVoiceStatus,
  voiceCallStore,
  voiceLevel,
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
  if (call.speaking) return "Speaking…"
  return call.micMuted ? "Microphone muted" : "Listening…"
}

const HALO_COLORS: [string, string, string, string] = ["#5eead4", "#46baec", "#e633a4", "#00faa7"]
const ATTACK = 0.45
const DECAY = 0.08

export function followVoiceLevel(element: HTMLElement): () => void {
  let level = 0
  let written = ""
  let frame = 0
  const tick = () => {
    const target = voiceLevel(voiceCallStore.get())
    level += (target - level) * (target > level ? ATTACK : DECAY)
    const next = level.toFixed(3)
    if (next !== written) element.style.setProperty("--voice-level", next)
    written = next
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => {
    cancelAnimationFrame(frame)
    element.style.removeProperty("--voice-level")
  }
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function VoiceHalo({
  place,
  bot,
  radius,
  className,
  children,
}: {
  place: PlaceId
  bot: number
  radius: number
  className?: string
  children: ReactNode
}) {
  const phase = useVoicePhase(place, bot)
  const halo = useRef<HTMLDivElement>(null)
  const active = phase === "connecting" || phase === "live"
  useEffect(() => holdVoiceCall(place, bot), [place, bot])
  useEffect(() => {
    const element = halo.current
    if (element === null || phase !== "live" || prefersReducedMotion()) return
    return followVoiceLevel(element)
  }, [phase])
  return (
    <div
      ref={halo}
      className={cx("relative", className)}
      data-voice-halo={active ? "active" : "idle"}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute"
        data-voice-aura=""
        style={{
          inset: "calc(var(--voice-level, 0) * -12px - 2px)",
          borderRadius: `calc(${String(radius)}px + var(--voice-level, 0) * 12px + 2px)`,
          background: `linear-gradient(90deg, ${HALO_COLORS.join(", ")})`,
          filter: "blur(calc(8px + var(--voice-level, 0) * 16px))",
          opacity: active ? "calc(0.18 + var(--voice-level, 0) * 0.7)" : 0,
          transition: "opacity 450ms ease",
        }}
      />
      <ComposerLoader active={active} colors={HALO_COLORS} radius={radius}>
        {children}
      </ComposerLoader>
    </div>
  )
}

const BARS = [0.55, 1, 0.75, 0.4]

export function VoiceLiveStatus({ place, bot, agent }: { place: PlaceId; bot: number; agent: string }) {
  const call = useVoiceCall(place, bot)
  if (call === null) return null
  if (call.phase === "ended") {
    return (
      <div className="flex min-h-12 items-center gap-2 px-4 pt-3 pb-1" data-voice-status="ended" role="alert">
        <p className="min-w-0 flex-1 text-body-2-regular text-text-destructive">{call.error ?? "Voice Mode ended"}</p>
        <Button iconOnly aria-label="Dismiss" data-voice-dismiss="" leadingIcon={RiCloseLine} size="small" variant="quiet" onClick={endVoiceMode} />
      </div>
    )
  }
  const live = call.phase === "live" && !call.micMuted
  return (
    <div aria-live="polite" className="flex min-h-12 min-w-0 items-center gap-3 px-4 pt-3 pb-1" data-voice-status={call.phase}>
      <span aria-hidden className="flex h-5 shrink-0 items-center gap-0.5" data-voice-bars="">
        {BARS.map((weight, index) => (
          <span
            key={index}
            className={cx("h-full w-1 origin-center rounded-full", live ? "bg-accent-500" : "bg-foreground-icon-tertiary")}
            style={{ transform: `scaleY(calc(0.25 + var(--voice-level, 0) * ${String(weight * 0.75)}))` }}
          />
        ))}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-caption-1-medium text-text-tertiary">{headline(call, agent)}</p>
        <p className={cx("truncate text-body-regular", call.heard === "" ? "text-text-tertiary" : "text-text-primary")} data-voice-heard="">
          {call.heard === "" ? `Talk to ${agent}…` : call.heard}
        </p>
      </div>
    </div>
  )
}

export function VoiceControls({ place, bot, agent, className }: { place: PlaceId; bot: number; agent: string; className?: string }) {
  const call = useVoiceCall(place, bot)
  if (call === null || call.phase === "ended") return null
  return (
    <>
      <PromptInputButton
        active={call.micMuted}
        aria-label={call.micMuted ? "Unmute microphone" : "Mute microphone"}
        aria-pressed={call.micMuted}
        className={cx("rounded-full", call.micMuted && "text-text-destructive hover:text-text-destructive", className)}
        data-voice-mic=""
        onClick={toggleVoiceMic}
      >
        {call.micMuted ? <RiMicOffLine size={18} /> : <RiMicLine size={18} />}
      </PromptInputButton>
      <PromptInputButton
        active={call.agentMuted}
        aria-label={call.agentMuted ? `Unmute ${agent}` : `Mute ${agent}`}
        aria-pressed={call.agentMuted}
        className={cx("rounded-full", className)}
        data-voice-speaker=""
        onClick={toggleVoiceAgentAudio}
      >
        {call.agentMuted ? <RiVolumeMuteLine size={18} /> : <RiVolumeUpLine size={18} />}
      </PromptInputButton>
      <PromptInputButton
        aria-label="End Voice Mode"
        className={cx("rounded-full bg-background-tertiary-default text-text-destructive hover:bg-background-tertiary-hover hover:text-text-destructive", className)}
        data-voice-end=""
        title="End Voice Mode"
        onClick={endVoiceMode}
      >
        <RiStopFill size={16} />
      </PromptInputButton>
    </>
  )
}

export function VoiceReply({ place, bot, text }: { place: PlaceId; bot: number; text: string }) {
  return (
    <div data-voice-reply="">
      <AssistantParts
        live
        header={
          <p className="flex items-center gap-1 text-caption-1-regular text-text-tertiary">
            <RiVoiceprintLine aria-hidden size={12} />
            Voice
          </p>
        }
        messageKey="voice"
        owner={{ place, bot }}
        parts={[{ type: "text", text }]}
      />
    </div>
  )
}
