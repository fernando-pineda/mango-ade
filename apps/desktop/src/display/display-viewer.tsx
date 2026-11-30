import { useEffect, useRef, useState, type RefObject } from "react"

import { HaloButton } from "@/components/ui/halo-button"
import {
  controlDisplay,
  DISPLAY_DELTA,
  DISPLAY_ENDED,
  DISPLAY_FAILED,
  DISPLAY_KEY,
  DISPLAY_LIVE,
  DISPLAY_LOST,
  sendDisplayInput,
  unwatchDisplay,
  watchDisplay,
  type DisplayTarget,
  type OwnerInput,
} from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"
import { report } from "@/lib/report"
import { controlStore } from "@/state/display-control"

import { codecOf } from "./h264"
import { keysymOf } from "./keysyms"

type Phase =
  | { kind: "connecting" }
  | { kind: "live" }
  | { kind: "reconnecting" }
  | { kind: "closed" }
  | { kind: "failed"; message: string }
  | { kind: "unsupported" }

const MAX_DECODE_QUEUE = 2
const FRAME_US = 1_000_000 / 30
const BUTTONS = ["Left", "Middle", "Right"] as const

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible")
  useEffect(() => {
    const update = () => {
      setVisible(document.visibilityState === "visible")
    }
    document.addEventListener("visibilitychange", update)
    return () => {
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  return visible
}

function decoderFor(canvas: RefObject<HTMLCanvasElement | null>, onPhase: (phase: Phase) => void) {
  let decoder: VideoDecoder | null = null
  let codec: string | null = null
  let needKey = true
  let timestamp = 0
  let shown = false

  const draw = (frame: VideoFrame) => {
    const element = canvas.current
    const context = element?.getContext("2d")
    if (element && context) {
      if (element.width !== frame.displayWidth) element.width = frame.displayWidth
      if (element.height !== frame.displayHeight) element.height = frame.displayHeight
      context.drawImage(frame, 0, 0)
      if (!shown) {
        shown = true
        onPhase({ kind: "live" })
      }
    }
    frame.close()
  }

  const fail = (error: DOMException) => {
    onPhase(error.name === "NotSupportedError" ? { kind: "unsupported" } : { kind: "failed", message: error.message })
  }

  const restart = () => {
    if (decoder?.state === "configured") decoder.reset()
    codec = null
    needKey = true
    shown = false
  }

  const decode = (key: boolean, data: Uint8Array) => {
    if (key) {
      const next = codecOf(data)
      if (next !== null && next !== codec) {
        decoder ??= new VideoDecoder({ output: draw, error: fail })
        decoder.configure({ codec: next, optimizeForLatency: true })
        codec = next
      }
      needKey = false
    } else if (needKey || !decoder || decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      needKey = true
      return
    }
    if (decoder?.state !== "configured") return
    timestamp += FRAME_US
    decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }))
  }

  const close = () => {
    if (decoder && decoder.state !== "closed") decoder.close()
  }

  return { decode, restart, close }
}

function displayPoint(event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null {
  const canvas = event.currentTarget
  const rect = canvas.getBoundingClientRect()
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
  const left = rect.left + (rect.width - canvas.width * scale) / 2
  const top = rect.top + (rect.height - canvas.height * scale) / 2
  const x = Math.floor((event.clientX - left) / scale)
  const y = Math.floor((event.clientY - top) / scale)
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null
  return { x, y }
}

function inputSender(viewer: () => number | null, onReleased: () => void) {
  let queue: OwnerInput[] = []
  let sending = false
  const pump = async () => {
    sending = true
    for (let next = queue.shift(); next; next = queue.shift()) {
      const id = viewer()
      if (id === null) break
      if ((await sendDisplayInput(id, next)) === "released") {
        queue = []
        onReleased()
      }
    }
    sending = false
  }
  return {
    send(input: OwnerInput) {
      const last = queue.at(-1)
      if ("PointerMove" in input && last && "PointerMove" in last) queue[queue.length - 1] = input
      else queue.push(input)
      if (!sending) pump().catch(report)
    },
    clear() {
      queue = []
    },
  }
}

function Overlay({ phase, onStart }: { phase: Phase; onStart: () => void }) {
  if (phase.kind === "live") return null
  const text = {
    connecting: "Starting the display…",
    reconnecting: "Connection lost, reconnecting…",
    closed: "The display is closed.",
    failed: phase.kind === "failed" ? phase.message : "",
    unsupported: "This system cannot decode H.264 video, so the display cannot be shown.",
  }[phase.kind]
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 p-6 text-center text-muted-foreground">
      <p className="max-w-md">{text}</p>
      {phase.kind === "closed" || phase.kind === "failed" ? (
        <HaloButton type="button" onClick={onStart}>
          Start
        </HaloButton>
      ) : null}
    </div>
  )
}

export function DisplayViewer({ target, browser }: { target: DisplayTarget; browser: boolean }) {
  const [run, setRun] = useState(0)
  const visible = useDocumentVisible()
  const targetKey = target.kind === "owner" ? "owner" : `${target.place}:${String(target.session)}`
  if (!visible) return <div className="size-full bg-black" />
  return (
    <DisplayStream
      key={`${targetKey}:${String(browser)}:${String(run)}`}
      browser={browser}
      target={target}
      onStart={() => {
        setRun((count) => count + 1)
      }}
    />
  )
}

function DisplayStream({ target, browser, onStart }: { target: DisplayTarget; browser: boolean; onStart: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewer = useRef<number | null>(null)
  const sender = useRef<ReturnType<typeof inputSender> | null>(null)
  const [phase, setPhase] = useState<Phase>(() =>
    typeof VideoDecoder === "undefined" ? { kind: "unsupported" } : { kind: "connecting" },
  )
  const [control, setControl] = useState(false)
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (typeof VideoDecoder === "undefined") return
    const decoder = decoderFor(canvas, (next) => {
      setPhase(next)
    })
    const release = () => {
      setControl(false)
      sender.current?.clear()
    }
    sender.current = inputSender(() => viewer.current, release)
    let closed = false
    watchDisplay(target, browser, (tag, bytes) => {
      if (tag === DISPLAY_KEY || tag === DISPLAY_DELTA) decoder.decode(tag === DISPLAY_KEY, bytes)
      else if (tag === DISPLAY_LIVE) decoder.restart()
      else if (tag === DISPLAY_LOST) {
        release()
        setPhase({ kind: "reconnecting" })
      } else if (tag === DISPLAY_ENDED) {
        release()
        setPhase({ kind: "closed" })
      } else if (tag === DISPLAY_FAILED) {
        release()
        setPhase({ kind: "failed", message: new TextDecoder().decode(bytes) })
      }
    })
      .then((id) => {
        if (closed) unwatchDisplay(id).catch(report)
        else viewer.current = id
      })
      .catch((error: unknown) => {
        setPhase({ kind: "failed", message: String(error) })
      })
    return () => {
      closed = true
      decoder.close()
      if (viewer.current !== null) unwatchDisplay(viewer.current).catch(report)
      viewer.current = null
      sender.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the parent remounts this stream when the target changes
  }, [])

  useEffect(() => {
    controlStore.set(control)
    if (!control) return
    const onBlur = () => {
      const id = viewer.current
      setControl(false)
      if (id !== null) controlDisplay(id, false).catch(report)
    }
    window.addEventListener("blur", onBlur)
    return () => {
      window.removeEventListener("blur", onBlur)
      controlStore.set(false)
    }
  }, [control])

  const toggleControl = () => {
    const id = viewer.current
    if (id === null) return
    controlDisplay(id, !control)
      .then((outcome) => {
        setHeld(outcome === "held")
        setControl(outcome === "controlled")
        if (outcome === "controlled") canvas.current?.focus()
      })
      .catch(report)
  }

  const onKey = (event: React.KeyboardEvent, pressed: boolean) => {
    if (!control) return
    event.preventDefault()
    event.stopPropagation()
    const keysym = keysymOf(event, IS_MAC)
    if (keysym !== null) sender.current?.send({ Key: { keysym, pressed } })
  }

  const onButton = (event: React.PointerEvent<HTMLCanvasElement>, pressed: boolean) => {
    const name = BUTTONS[event.button]
    if (!control || !name) return
    event.preventDefault()
    const point = displayPoint(event)
    if (point) sender.current?.send({ PointerMove: point })
    sender.current?.send({ Button: { button: name, pressed } })
  }

  return (
    <div className="relative flex size-full items-center justify-center overflow-hidden bg-black">
      <canvas
        ref={canvas}
        className="size-full object-contain outline-none"
        tabIndex={0}
        onContextMenu={(event) => {
          if (control) event.preventDefault()
        }}
        onKeyDown={(event) => {
          onKey(event, true)
        }}
        onKeyUp={(event) => {
          onKey(event, false)
        }}
        onPointerDown={(event) => {
          onButton(event, true)
        }}
        onPointerMove={(event) => {
          const point = control ? displayPoint(event) : null
          if (point) sender.current?.send({ PointerMove: point })
        }}
        onPointerUp={(event) => {
          onButton(event, false)
        }}
        onWheel={(event) => {
          if (!control) return
          if (event.deltaY !== 0) sender.current?.send({ Scroll: event.deltaY > 0 ? "Down" : "Up" })
          else if (event.deltaX !== 0) sender.current?.send({ Scroll: event.deltaX > 0 ? "Right" : "Left" })
        }}
      />
      <Overlay phase={phase} onStart={onStart} />
      {phase.kind === "live" ? (
        <div className="absolute top-3 right-3 flex items-center gap-2">
          {held ? <span className="text-muted-foreground text-xs">Another viewer has control</span> : null}
          <HaloButton type="button" onClick={toggleControl}>
            {control ? "Release control" : "Take control"}
          </HaloButton>
        </div>
      ) : null}
    </div>
  )
}
