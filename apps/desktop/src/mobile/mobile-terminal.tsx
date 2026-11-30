import { useEffect, useLayoutEffect, useRef } from "react"

import type { PlaceId } from "@/lib/ipc"
import { sessionKey } from "@/state/places"
import { conditions, showTerminal, type WarmTerminal } from "@/terminal/warm-terminals"

const MOBILE_TERMINAL_THEME = {
  background: "#000000",
  foreground: "#f2f2f2",
  cursor: "#f2a33a",
  selectionBackground: "#f2a33a55",
}

const MOBILE_FONT_SIZE = 12

export function MobileTerminal({ place, session }: { place: PlaceId; session: number }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const slotRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef<WarmTerminal | null>(null)
  const key = sessionKey(place, session)
  const condition = conditions.use((map) => map.get(key) ?? "attaching")

  useLayoutEffect(() => {
    const slot = slotRef.current
    if (!slot) return
    const terminal = showTerminal(slot, place, session)
    terminal.term.options.theme = MOBILE_TERMINAL_THEME
    terminal.term.options.fontSize = MOBILE_FONT_SIZE
    shownRef.current = terminal
    const rect = containerRef.current?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      terminal.fit({ width: rect.width, height: rect.height })
    }
    return () => {
      shownRef.current = null
      if (terminal.host.parentElement === slot) terminal.host.remove()
    }
  }, [place, session])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) shownRef.current?.fit({ width, height })
    })
    observer.observe(container)
    return () => {
      observer.disconnect()
    }
  }, [place, session])

  return (
    <div ref={containerRef} className="relative min-h-0 flex-1 overflow-hidden bg-black px-2 py-1.5" data-mobile-terminal={key}>
      <div ref={slotRef} className="size-full" />
      {condition === "lost" || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/75 text-[14px] text-white/60">
          {condition === "lost" ? "Reconnecting…" : "Session ended"}
        </div>
      ) : null}
    </div>
  )
}
