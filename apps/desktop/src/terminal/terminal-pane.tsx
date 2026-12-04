import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { EmptyState, ProgressBar, Toast } from "rift-ds"

import { formatSize } from "@/files/format"
import { takeoverSession, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { placesStore, sessionKey } from "@/state/places"

import { MobileHandoffOverlay } from "./mobile-handoff-overlay"
import { PANE_PADDING_PX, type Box } from "./pane-grid"
import { pasteStore, type PasteState } from "./paste"
import { conditions, showTerminal, type WarmTerminal } from "./warm-terminals"

function PasteStatus({ state }: { state: PasteState | undefined }) {
  if (state?.kind !== "uploading" && state?.kind !== "failed") return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
      {state.kind === "uploading" ? (
        <Toast
          className="max-w-full min-w-0"
          action={
            <ProgressBar
              aria-label={`Uploading ${state.progress.name}`}
              size="compact"
              value={(state.progress.sent / Math.max(state.progress.total, 1)) * 100}
            />
          }
          description={`${formatSize(state.progress.sent)} of ${formatSize(state.progress.total)}`}
          icon="upload"
          title={state.progress.name}
          variant="neutral"
        />
      ) : (
        <Toast className="max-w-full min-w-0 [&_p]:wrap-anywhere" description={state.reason} title="Paste failed" variant="error" />
      )}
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
    <div className="relative size-full bg-background" style={{ padding: PANE_PADDING_PX }}>
      <div ref={slot} className="size-full" />
      {(condition === "lost" && placeStatus !== "updating") || condition === "ended" ? (
        <EmptyState
          className="pointer-events-none absolute inset-0 bg-background/60"
          icon={condition === "lost" ? "sync" : "terminal"}
          size="compact"
          title={condition === "lost" ? "Reconnecting" : "Session ended"}
        />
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
