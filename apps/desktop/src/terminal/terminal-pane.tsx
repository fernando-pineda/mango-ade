import { useEffect, useRef } from "react"

import type { PlaceId } from "@/lib/ipc"
import { sessionKey } from "@/state/places"

import { conditions, showTerminal, type WarmTerminal } from "./warm-terminals"

export function TerminalPane({ place, session, focused }: { place: PlaceId; session: number; focused: boolean }) {
  const slot = useRef<HTMLDivElement>(null)
  const shown = useRef<WarmTerminal | null>(null)
  const key = sessionKey(place, session)
  const condition = conditions.use((map) => map.get(key) ?? "attaching")

  useEffect(() => {
    const element = slot.current
    if (!element) return
    const terminal = showTerminal(element, place, session)
    shown.current = terminal
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (element.clientWidth > 0 && element.clientHeight > 0) terminal.fit.fit()
      })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      shown.current = null
      if (terminal.host.parentElement === element) terminal.host.remove()
    }
  }, [place, session])

  useEffect(() => {
    if (focused) shown.current?.term.focus()
  }, [focused, place, session])

  return (
    <div className="relative size-full bg-[#1c1c1c] p-1">
      <div ref={slot} className="size-full" />
      {condition === "lost" || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/60 text-muted-foreground">
          {condition === "lost" ? "Reconnecting" : "Session ended"}
        </div>
      ) : null}
    </div>
  )
}
