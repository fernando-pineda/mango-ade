import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window"
import {
  RiArrowLeftUpLine,
  RiArrowRightUpLine,
  RiArrowUpLine,
  RiCloseLine,
  RiKeyboardLine,
  RiMicLine,
  RiPauseLine,
  RiPlayLine,
  RiStopFill,
} from "@remixicon/react"
import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"

import { closeHud, dockHud, pauseLive, resumeLive, type HudDock } from "./ipc"
import { ConfirmationCard, LatencyBadge, MuteButton, Waveform } from "./parts"
import { STATE_LABELS, installLiveKeys, isActive, liveStore, runText, setInput, openLiveControl, stopEverything } from "./store"

export const HUD_WIDTH = 560
export const HUD_HEIGHT = 68
export const HUD_CONFIRM_HEIGHT = 172

const DOCKS: readonly { edge: HudDock; label: string; icon: typeof RiArrowUpLine }[] = [
  { edge: "left", label: "Dock to the top left", icon: RiArrowLeftUpLine },
  { edge: "center", label: "Dock to the top center", icon: RiArrowUpLine },
  { edge: "right", label: "Dock to the top right", icon: RiArrowRightUpLine },
]

function Orb({ level, busy }: { level: number; busy: boolean }) {
  return (
    <span aria-hidden className="relative flex size-7 shrink-0 items-center justify-center" data-live-orb="">
      <span
        className={cx("absolute inset-0 rounded-full bg-button-primary opacity-25 transition-transform duration-100", busy && "animate-pulse motion-reduce:animate-none")}
        style={{ transform: `scale(${String(1 + Math.min(level, 1) * 0.5)})` }}
      />
      <span className="size-3.5 rounded-full bg-button-primary" />
    </span>
  )
}

export function LiveControlHud() {
  const view = liveStore.use((current) => current)
  const [text, setText] = useState("")
  const active = isActive(view.state)
  const voice = view.input === "voice"
  const confirming = view.confirmation !== null
  useEffect(() => {
    openLiveControl()
    return installLiveKeys()
  }, [])
  useEffect(() => {
    void getCurrentWindow()
      .setSize(new LogicalSize(HUD_WIDTH, confirming ? HUD_CONFIRM_HEIGHT : HUD_HEIGHT))
      .catch(report)
  }, [confirming])
  return (
    <div className="flex h-full w-full items-start justify-center p-1" data-screen="live-control-hud">
      <div className="flex w-full flex-col gap-1.5 rounded-[26px] border border-separator-border bg-background-full/95 p-1.5 shadow-xs backdrop-blur" data-live-hud="">
        <div className="flex h-11 items-center gap-1.5 ps-1.5 pe-1" data-tauri-drag-region>
          <Orb busy={active} level={voice && !view.muted ? view.level : 0} />
          <div className="flex min-w-0 flex-col" data-tauri-drag-region>
            <span className="truncate text-body-2-medium text-text-primary">{STATE_LABELS[view.state]}</span>
            <LatencyBadge compact steps={view.steps} />
          </div>
          <input
            aria-label="Steer Live Control"
            className="mx-1 h-8 min-w-0 flex-1 rounded-full bg-background-tertiary-default px-3 text-body-2-regular text-text-primary outline-none placeholder:text-text-placeholder focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            placeholder={view.transcript && !view.transcript.final ? view.transcript.text : active ? "Steer…" : "Ask Live Control…"}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const value = text
                setText("")
                void runText(value)
              }
            }}
          />
          {voice ? <Waveform active={!view.muted} bars={4} level={view.level} /> : null}
          <Button
            aria-label={voice ? "Switch to typing (⌘D)" : "Switch to voice (⌘D)"}
            iconOnly
            leadingIcon={voice ? RiMicLine : RiKeyboardLine}
            size="small"
            variant={voice ? "primary" : "quiet"}
            onClick={() => {
              void setInput(voice ? "typing" : "voice")
            }}
          />
          {voice ? <MuteButton /> : null}
          {view.state === "paused" || view.state === "paused_by_user" ? (
            <Button aria-label="Resume" iconOnly leadingIcon={RiPlayLine} size="small" variant="quiet" onClick={() => void resumeLive().catch(report)} />
          ) : active ? (
            <Button aria-label="Pause" iconOnly leadingIcon={RiPauseLine} size="small" variant="quiet" onClick={() => void pauseLive().catch(report)} />
          ) : null}
          {active ? (
            <Button aria-label="Stop (Esc Esc)" iconOnly leadingIcon={RiStopFill} size="small" variant="danger" onClick={() => void stopEverything()} />
          ) : null}
          <div className="flex items-center" role="group" aria-label="Dock">
            {DOCKS.map((dock) => (
              <Button key={dock.edge} aria-label={dock.label} iconOnly leadingIcon={dock.icon} size="xs" variant="quiet" onClick={() => void dockHud(dock.edge).catch(report)} />
            ))}
          </div>
          <Button
            aria-label="Collapse Live Control"
            iconOnly
            leadingIcon={RiCloseLine}
            size="xs"
            variant="quiet"
            onClick={() => {
              void closeHud().catch(() => getCurrentWindow().close())
            }}
          />
        </div>
        <ConfirmationCard compact />
      </div>
    </div>
  )
}

export default LiveControlHud
