import { FitAddon } from "@xterm/addon-fit"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal } from "@xterm/xterm"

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
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { sessionKey, type SessionKey } from "@/state/places"

type Condition = "attaching" | "live" | "lost" | "ended"

export type WarmTerminal = { host: HTMLDivElement; term: Terminal; fit: FitAddon; dispose: () => void }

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

const warm = new Map<SessionKey, WarmTerminal>()

export const conditions = createStore<ReadonlyMap<SessionKey, Condition>>(new Map())

function setCondition(key: SessionKey, condition: Condition) {
  conditions.set(new Map(conditions.get()).set(key, condition))
}

function binaryBytes(data: string): Uint8Array {
  return Uint8Array.from(data, (char) => char.charCodeAt(0) & 0xff)
}

function loadWebgl(term: Terminal) {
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

function open(slot: HTMLElement, place: PlaceId, session: number, key: SessionKey): WarmTerminal {
  const host = document.createElement("div")
  host.className = "size-full"
  host.dataset.testid = "terminal"
  slot.append(host)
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
  if (WEBGL) loadWebgl(term)
  fit.fit()
  for (const query of HOLDER_ANSWERED_QUERIES) term.parser.registerCsiHandler(query, () => true)
  setCondition(key, "attaching")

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
      setCondition(key, "live")
    } else if (tag === FRAME_LOST) {
      setCondition(key, "lost")
    } else if (tag === FRAME_ENDED) {
      setCondition(key, "ended")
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

  const dispose = () => {
    disposed = true
    typed.dispose()
    binary.dispose()
    resized.dispose()
    if (attachment !== null) detach(attachment).catch(report)
    term.dispose()
    host.remove()
  }
  return { host, term, fit, dispose }
}

export function showTerminal(slot: HTMLElement, place: PlaceId, session: number): WarmTerminal {
  const key = sessionKey(place, session)
  const existing = warm.get(key)
  if (existing) {
    slot.append(existing.host)
    existing.fit.fit()
    return existing
  }
  const created = open(slot, place, session, key)
  warm.set(key, created)
  return created
}

export function disposeGone(isGone: (key: SessionKey) => boolean) {
  const gone = [...warm.keys()].filter(isGone)
  if (gone.length === 0) return
  const remaining = new Map(conditions.get())
  for (const key of gone) {
    warm.get(key)?.dispose()
    warm.delete(key)
    remaining.delete(key)
  }
  conditions.set(remaining)
}
