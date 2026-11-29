import { FitAddon } from "@xterm/addon-fit"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal } from "@xterm/xterm"
import { useEffect, useRef, useState } from "react"

import {
  attach,
  detach,
  FRAME_ENDED,
  FRAME_LOST,
  FRAME_OUTPUT,
  FRAME_SNAPSHOT,
  resize,
  sendInput,
  type PlaceId,
} from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"

type Condition = "attaching" | "live" | "lost" | "ended"

const THEME = {
  background: "#1c1c1c",
  foreground: "#e6e6e6",
  cursor: "#f2a33a",
  selectionBackground: "#f2a33a55",
}

const encoder = new TextEncoder()

const WEBGL = IS_MAC

const HOLDER_ANSWERED_QUERIES = [
  { final: "c" },
  { prefix: ">", final: "c" },
  { final: "n" },
  { intermediates: "$", final: "p" },
  { prefix: "?", intermediates: "$", final: "p" },
]

function binaryBytes(data: string): Uint8Array {
  return Uint8Array.from(data, (char) => char.charCodeAt(0) & 0xff)
}

function report(error: unknown) {
  console.error(error)
}

export function TerminalPane({ place, session, focused }: { place: PlaceId; session: number; focused: boolean }) {
  const container = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const [condition, setCondition] = useState<Condition>("attaching")

  useEffect(() => {
    const host = container.current
    if (!host) return
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      scrollback: 5000,
      cursorBlink: false,
      theme: THEME,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    if (WEBGL) {
      try {
        const webgl = new WebglAddon()
        webgl.onContextLoss(() => {
          console.warn("terminal WebGL context lost, using the DOM renderer")
          webgl.dispose()
          term.refresh(0, term.rows - 1)
        })
        term.loadAddon(webgl)
      } catch (error) {
        report(error)
      }
    }
    fit.fit()
    terminal.current = term
    for (const query of HOLDER_ANSWERED_QUERIES) term.parser.registerCsiHandler(query, () => true)

    let attachment: number | null = null
    let disposed = false
    let replays = 0
    const onFrame = (tag: number, bytes: Uint8Array) => {
      if (tag === FRAME_OUTPUT) {
        term.write(bytes)
      } else if (tag === FRAME_SNAPSHOT) {
        term.reset()
        replays += 1
        term.write(bytes, () => {
          replays -= 1
        })
        setCondition("live")
      } else if (tag === FRAME_LOST) {
        setCondition("lost")
      } else if (tag === FRAME_ENDED) {
        setCondition("ended")
      }
    }
    attach(place, session, { cols: term.cols, rows: term.rows }, onFrame).then((id) => {
      if (disposed) void detach(id).catch(report)
      else attachment = id
    }, report)

    const typed = term.onData((data) => {
      if (replays > 0) return
      sendInput(place, session, encoder.encode(data)).catch(report)
    })
    const binary = term.onBinary((data) => {
      if (replays > 0) return
      sendInput(place, session, binaryBytes(data)).catch(report)
    })
    const resized = term.onResize((size) => {
      if (attachment !== null) resize(attachment, size).catch(report)
    })
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit()
      })
    })
    observer.observe(host)

    return () => {
      disposed = true
      observer.disconnect()
      cancelAnimationFrame(frame)
      typed.dispose()
      binary.dispose()
      resized.dispose()
      if (attachment !== null) detach(attachment).catch(report)
      terminal.current = null
      term.dispose()
    }
  }, [place, session])

  useEffect(() => {
    if (focused) terminal.current?.focus()
  }, [focused])

  return (
    <div className="relative size-full bg-[#1c1c1c] p-1">
      <div ref={container} className="size-full" data-testid="terminal" />
      {condition === "lost" || condition === "ended" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/60 text-muted-foreground">
          {condition === "lost" ? "Reconnecting" : "Session ended"}
        </div>
      ) : null}
    </div>
  )
}
