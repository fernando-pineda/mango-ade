import { AnimatePresence, motion } from "motion/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { SmartphoneIcon } from "@/components/animate-ui/icons/smartphone"
import { Button } from "@/components/ui/button"
import { sendInput, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { placesStore, sessionKey } from "@/state/places"
import { conditions, disposeTerminal, showTerminal, type WarmTerminal } from "@/terminal/warm-terminals"

import { useMobileForeground } from "./mobile-lifecycle"
import { createMobileFitScheduler, type MobileFitScheduler } from "./mobile-terminal-fit"
import { attachMobileTerminalTouch, type MouseEncoding } from "./mobile-terminal-touch"

const MOBILE_TERMINAL_THEME = {
  background: "#000000",
  foreground: "#f2f2f2",
  cursor: "#f2a33a",
  selectionBackground: "#f2a33a55",
}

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
    terminal.term.options.theme = MOBILE_TERMINAL_THEME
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
      openLinkAt: (col, row, urlsOnly) => shownRef.current?.openLinkAt(col, row, urlsOnly) ?? false,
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
      className="mobile-terminal-surface relative min-h-0 flex-1 overflow-hidden bg-black px-2 py-1.5"
      data-mobile-terminal={key}
    >
      <div ref={slotRef} className="size-full" />
      {(condition === "lost" && placeStatus !== "updating") || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/75 text-[14px] text-white/60">
          {condition === "lost" ? "Reconnecting…" : "Session ended"}
        </div>
      ) : null}
      <AnimatePresence>
        {condition === "taken-over" ? (
          <motion.div
            key="taken-over"
            animate={{ opacity: 1 }}
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/85 p-5 backdrop-blur-sm"
            data-mobile-taken-over="true"
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          >
            <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-2xl border border-white/10 bg-[#111114] p-5 text-center shadow-2xl">
              <div className="flex size-10 items-center justify-center rounded-xl bg-primary/15 text-primary ring-1 ring-primary/30">
                <SmartphoneIcon size={18} />
              </div>
              <div className="space-y-1">
                <p className="text-[15px] font-medium text-white">Switched to desktop</p>
                <p className="text-[13px] text-white/60">This session is now active on your desktop.</p>
              </div>
              <Button className="mt-1 w-full rounded-xl" onClick={resumeOnMobile}>
                Resume on mobile
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
