import { RiErrorWarningLine, RiUpload2Line } from "@remixicon/react"
import { AnimatePresence, motion } from "motion/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { ProgressBar } from "@/components/base/progress/progress"
import { NoticeCard } from "@/components/notice-card"
import { formatSize } from "./format-size"
import { takeoverSession, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { placesStore, sessionKey } from "@/state/places"

import { MobileHandoffOverlay } from "./mobile-handoff-overlay"
import { PANE_PADDING_PX, type Box } from "./pane-grid"
import { pasteStore, type PasteState } from "./paste"
import { conditions, showTerminal, type WarmTerminal } from "./warm-terminals"

function PasteStatus({ state }: { state: PasteState | undefined }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
      <AnimatePresence initial={false}>
        {state?.kind === "uploading" ? (
          <motion.div
            key="uploading"
            animate={{ opacity: 1, y: 0 }}
            className="flex w-96 max-w-full items-center gap-3 rounded-2xl border border-border-button-default bg-background-primary-default px-3 py-2.5 shadow-dropdown"
            exit={{ opacity: 0, y: 12 }}
            initial={{ opacity: 0, y: 12 }}
            role="status"
          >
            <RiUpload2Line className="shrink-0 text-text-secondary" size={14} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate">{state.progress.name}</span>
                <span className="shrink-0 text-body-2-regular text-text-secondary tabular-nums">
                  {formatSize(state.progress.sent)} of {formatSize(state.progress.total)}
                </span>
              </div>
              <ProgressBar aria-label={`Uploading ${state.progress.name}`} maxValue={Math.max(state.progress.total, 1)} size="sm" value={state.progress.sent} />
            </div>
          </motion.div>
        ) : state?.kind === "failed" ? (
          <motion.div
            key="failed"
            animate={{ opacity: 1, y: 0 }}
            className="w-96 max-w-full"
            exit={{ opacity: 0, y: 12 }}
            initial={{ opacity: 0, y: 12 }}
            role="alert"
          >
            <NoticeCard className="[&_div]:wrap-anywhere" description={state.reason} icon={RiErrorWarningLine} title="Paste failed" tone="error" />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

export function TerminalPane({
  place,
  session,
  focused,
  box,
}: {
  place: PlaceId
  session: number
  focused: boolean
  box: Box | undefined
}) {
  const slot = useRef<HTMLDivElement>(null)
  const shown = useRef<WarmTerminal | null>(null)
  const key = sessionKey(place, session)
  const entry = placesStore.use((state) => state.sessions.get(key))
  const placeStatus = placesStore.use(
    (state) => state.places.find((snapshot) => snapshot.place === place)?.status.kind,
  )
  const mobileViewing = entry?.session.mobileViewing ?? false
  const mobileViewingRef = useRef(mobileViewing)
  const wasMobileViewing = useRef(mobileViewing)
  const [takingOver, setTakingOver] = useState(false)
  const condition = conditions.use((map) => map.get(key) ?? "attaching")
  const paste = pasteStore.use((map) => map.get(key))
  const width = box?.width
  const height = box?.height

  useLayoutEffect(() => {
    mobileViewingRef.current = mobileViewing
  }, [mobileViewing])

  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    const terminal = showTerminal(element, place, session, { suppressResize: mobileViewingRef.current })
    shown.current = terminal
    return () => {
      shown.current = null
      if (terminal.host.parentElement === element) terminal.host.remove()
    }
  }, [place, session])

  useLayoutEffect(() => {
    const resumedFromMobile = wasMobileViewing.current && !mobileViewing
    wasMobileViewing.current = mobileViewing
    if (width !== undefined && height !== undefined) {
      shown.current?.fit({ width, height }, { suppressResize: mobileViewing, forceResize: resumedFromMobile || !mobileViewing })
    } else if (resumedFromMobile) {
      shown.current?.syncSize()
    }
  }, [width, height, place, session, mobileViewing])

  useEffect(() => {
    if (focused && !mobileViewing) shown.current?.term.focus()
  }, [focused, place, session, mobileViewing])

  const handleTakeover = () => {
    if (takingOver) return
    setTakingOver(true)
    const grid = shown.current?.gridForBox(width !== undefined && height !== undefined ? { width, height } : undefined) ?? {
      cols: 80,
      rows: 24,
    }
    void takeoverSession(place, session, grid)
      .catch(report)
      .finally(() => {
        setTakingOver(false)
      })
  }

  return (
    <div className="relative size-full bg-terminal-background" style={{ padding: PANE_PADDING_PX }}>
      <div ref={slot} className="size-full" />
      {(condition === "lost" && placeStatus !== "updating") || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background-full/60 text-text-secondary">
          {condition === "lost" ? "Reconnecting" : "Session ended"}
        </div>
      ) : null}
      <MobileHandoffOverlay
        open={mobileViewing}
        sessionName={entry?.session.name}
        takingOver={takingOver}
        onTakeover={handleTakeover}
      />
      <PasteStatus state={paste} />
    </div>
  )
}
