import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button, EmptyState, Stack, Text } from "rift-ds"

import { sendInput, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { placesStore, sessionKey } from "@/state/places"
import { conditions, disposeTerminal, showTerminal, type WarmTerminal } from "@/terminal/warm-terminals"

import "./mobile.css"
import { useMobileForeground } from "./mobile-lifecycle"
import { createMobileFitScheduler, type MobileFitScheduler } from "./mobile-terminal-fit"
import { attachMobileTerminalTouch, type MouseEncoding } from "./mobile-terminal-touch"

const SCRIM_STYLE = { backgroundColor: "color-mix(in srgb, var(--color-bg-page-primary) 85%, transparent)" }

const MOBILE_FONT_SIZE = 12

function readMouseEncoding(term: WarmTerminal["term"]): MouseEncoding {
  const core: unknown = term._core
  if (typeof core !== "object" || core === null || !("coreMouseService" in core)) return "SGR"
  const service = (core as { coreMouseService?: { activeEncoding?: unknown } }).coreMouseService
  const encoding = service?.activeEncoding
  if (encoding === "DEFAULT" || encoding === "SGR" || encoding === "SGR_PIXELS") return encoding
  return "SGR"
}

export function MobileTerminal({
  place,
  session,
  paused = false,
}: {
  place: PlaceId
  session: number
  paused?: boolean
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const slotRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef<WarmTerminal | null>(null)
  const schedulerRef = useRef<MobileFitScheduler | null>(null)
  const pausedRef = useRef(paused)
  const [resumeToken, setResumeToken] = useState(0)
  const foreground = useMobileForeground()
  const key = sessionKey(place, session)
  const condition = conditions.use((map) => map.get(key) ?? "attaching")
  const placeStatus = placesStore.use(
    (state) => state.places.find((snapshot) => snapshot.place === place)?.status.kind,
  )

  useLayoutEffect(() => {
    pausedRef.current = paused
    schedulerRef.current?.setPaused(paused)
  }, [paused])

  useEffect(() => {
    return () => {
      disposeTerminal(key)
    }
  }, [key])

  useLayoutEffect(() => {
    const slot = slotRef.current
    if (!slot || !foreground) return
    if (conditions.get().get(key) === "taken-over") return

    const terminal = showTerminal(slot, place, session, { mobile: true })
    terminal.term.options.fontSize = MOBILE_FONT_SIZE
    shownRef.current = terminal

    const scheduler = createMobileFitScheduler({
      applyFit: (box) => {
        shownRef.current?.fit(box)
      },
    })
    scheduler.setPaused(pausedRef.current)
    schedulerRef.current = scheduler

    const rect = containerRef.current?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      scheduler.fitImmediate({ width: rect.width, height: rect.height })
    }
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
      shownRef.current = null
      if (conditions.get().get(key) !== "taken-over") disposeTerminal(key)
    }
  }, [place, session, key, foreground, resumeToken])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) schedulerRef.current?.schedule({ width, height })
    })
    observer.observe(container)
    return () => {
      observer.disconnect()
    }
  }, [place, session])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    return attachMobileTerminalTouch(container, {
      getRect: () => {
        const terminal = shownRef.current
        const screen = terminal?.host.querySelector(".xterm-screen") ?? terminal?.host ?? container
        return screen.getBoundingClientRect()
      },
      getCellSize: () => shownRef.current?.cellSize() ?? null,
      getGridSize: () => {
        const term = shownRef.current?.term
        return { cols: term?.cols ?? 1, rows: term?.rows ?? 1 }
      },
      getBufferState: () => {
        const buffer = shownRef.current?.term.buffer.active
        return {
          type: buffer?.type ?? "normal",
          viewportY: buffer?.viewportY ?? 0,
          baseY: buffer?.baseY ?? 0,
        }
      },
      getMouseMode: () => shownRef.current?.term.modes.mouseTrackingMode ?? "none",
      getMouseEncoding: () => {
        const term = shownRef.current?.term
        return term ? readMouseEncoding(term) : "SGR"
      },
      isApplicationCursorKeys: () => shownRef.current?.term.modes.applicationCursorKeysMode ?? false,
      scrollLines: (lines) => {
        shownRef.current?.term.scrollLines(lines)
      },
      sendInput: (bytes) => {
        sendInput(place, session, bytes).catch(report)
      },
      openLinkAt: (col, row) => shownRef.current?.openLinkAt(col, row) ?? false,
      focus: () => {
        shownRef.current?.term.focus()
      },
    })
  }, [place, session])

  const resumeOnMobile = () => {
    disposeTerminal(key)
    setResumeToken((token) => token + 1)
  }

  return (
    <div
      ref={containerRef}
      className="mobile-terminal-surface mobile-terminal"
      data-mobile-terminal={key}
    >
      <div ref={slotRef} className="mobile-terminal-slot" />
      {(condition === "lost" && placeStatus !== "updating") || condition === "ended" ? (
        <Stack align="center" className="mobile-terminal-overlay mobile-terminal-status" justify="center" style={SCRIM_STYLE}>
          <Text tone="neutral">{condition === "lost" ? "Reconnecting…" : "Session ended"}</Text>
        </Stack>
      ) : null}
      {condition === "taken-over" ? (
        <Stack
          align="center"
          className="mobile-terminal-overlay mobile-terminal-taken-over"
          data-mobile-taken-over="true"
          justify="center"
          style={SCRIM_STYLE}
        >
          <EmptyState
            action={<Button label="Resume on mobile" onClick={resumeOnMobile} />}
            description="This session is now active on your desktop."
            icon="smartphone"
            title="Switched to desktop"
            variant="bordered"
          />
        </Stack>
      ) : null}
    </div>
  )
}
