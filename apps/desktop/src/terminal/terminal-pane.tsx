import { useEffect, useLayoutEffect, useRef } from "react"

import type { PlaceId } from "@/lib/ipc"
import { sessionKey } from "@/state/places"

import { PANE_PADDING_PX, type Box } from "./pane-grid"
import { conditions, showTerminal, type WarmTerminal } from "./warm-terminals"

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
  const condition = conditions.use((map) => map.get(key) ?? "attaching")
  const width = box?.width
  const height = box?.height

  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    const terminal = showTerminal(element, place, session)
    shown.current = terminal
    return () => {
      shown.current = null
      if (terminal.host.parentElement === element) terminal.host.remove()
    }
  }, [place, session])

  useLayoutEffect(() => {
    if (width !== undefined && height !== undefined) shown.current?.fit({ width, height })
  }, [width, height, place, session])

  useEffect(() => {
    if (focused) shown.current?.term.focus()
  }, [focused, place, session])

  return (
    <div className="relative size-full bg-[#1c1c1c]" style={{ padding: PANE_PADDING_PX }}>
      <div ref={slot} className="size-full" />
      {condition === "lost" || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/60 text-muted-foreground">
          {condition === "lost" ? "Reconnecting" : "Session ended"}
        </div>
      ) : null}
    </div>
  )
}
