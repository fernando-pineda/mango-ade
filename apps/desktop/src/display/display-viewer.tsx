import { RiGlobalLine } from "@remixicon/react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { addressUrl } from "@/display/address"
import {
  controlDisplay,
  isDisplayPageOnly,
  openDisplayUrl,
  pasteDisplay,
  resizeDisplay,
  DISPLAY_DELTA,
  DISPLAY_ENDED,
  DISPLAY_FAILED,
  DISPLAY_KEY,
  DISPLAY_LIVE,
  DISPLAY_LOST,
  DISPLAY_PAGE,
  parseDisplayPage,
  sendDisplayInputs,
  unwatchDisplay,
  watchDisplay,
  type DisplaySize,
  type DisplayTarget,
  type OwnerInput,
} from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"
import { useDocumentVisible } from "@/lib/visibility"
import { report } from "@/lib/report"
import { controlStore } from "@/state/display-control"
import { cx } from "@/utils/cx"

import { decoderFor, type Phase } from "./decoder"
import { keyActionOf, keysymOf } from "./keysyms"

const RESIZE_SETTLE_MS = 200
const BUTTONS = ["Left", "Middle", "Right"] as const
const NOTCH_PX = 100
const WHEEL_UNIT_PX = [1, NOTCH_PX / 3, NOTCH_PX * 8] as const
const TAP_SLOP_PX = 8
const PASTE_FALLBACK_KEYSYM = 0x76
const PASTE_RESET_CODES = new Set(["KeyV", "MetaLeft", "MetaRight", "ControlLeft", "ControlRight"])
const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"])

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false
  if ("isContentEditable" in target && target.isContentEditable === true) return true
  if ("tagName" in target && typeof target.tagName === "string") {
    return EDITABLE_TAGS.has(target.tagName.toUpperCase())
  }
  return false
}

function isBlankUrl(url: string): boolean {
  const lower = url.toLowerCase()
  return lower === "about:blank" || lower === "chrome://newtab" || lower === "chrome://newtab/"
}

function sizeOf(element: HTMLElement | null): DisplaySize | null {
  if (!element || element.clientWidth === 0 || element.clientHeight === 0) return null
  return { width: element.clientWidth, height: element.clientHeight }
}

function displayPoint(event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null {
  const canvas = event.currentTarget
  const rect = canvas.getBoundingClientRect()
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
  const left = rect.left + (rect.width - canvas.width * scale) / 2
  const x = Math.floor((event.clientX - left) / scale)
  const y = Math.floor((event.clientY - rect.top) / scale)
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null
  return { x, y }
}

type QueuedInput = { kind: "inputs"; inputs: OwnerInput[] } | { kind: "paste"; fallbackKeysym?: number }

function inputSender(viewer: () => number | null, onReleased: () => void) {
  let queue: QueuedInput[] = []
  let sending = false
  const release = () => {
    queue = []
    onReleased()
  }
  const pump = async () => {
    try {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const id = viewer()
        if (id === null) break
        if (next.kind === "paste") {
          const outcome = await pasteDisplay(id)
          if (outcome === "released") release()
          else if (outcome === "empty" && next.fallbackKeysym !== undefined) {
            const keysym = next.fallbackKeysym
            const keys = [{ Key: { keysym, pressed: true } }, { Key: { keysym, pressed: false } }]
            if ((await sendDisplayInputs(id, keys)) === "released") release()
          }
          continue
        }
        if ((await sendDisplayInputs(id, next.inputs)) === "released") release()
      }
    } catch (error) {
      release()
      report(error)
      const id = viewer()
      if (id !== null) controlDisplay(id, false).catch(report)
    } finally {
      sending = false
    }
  }
  const schedule = () => {
    if (sending) return
    sending = true
    queueMicrotask(() => void pump())
  }
  return {
    send(input: OwnerInput) {
      const last = queue.at(-1)
      if (last?.kind !== "inputs") {
        queue.push({ kind: "inputs", inputs: [input] })
      } else {
        const previous = last.inputs.at(-1)
        if (previous && "PointerMove" in previous && "PointerMove" in input) last.inputs[last.inputs.length - 1] = input
        else last.inputs.push(input)
      }
      schedule()
    },
    paste(fallbackKeysym?: number) {
      queue.push({ kind: "paste", fallbackKeysym })
      schedule()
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
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background-full/80 p-6 text-center text-text-secondary">
      <p className="max-w-md">{text}</p>
      {phase.kind === "closed" || phase.kind === "failed" ? (
        <Button variant="secondary" size="small" onClick={onStart}>
          Start
        </Button>
      ) : null}
    </div>
  )
}

export function DisplayViewer({
  target,
  browser,
  onTitle,
}: {
  target: DisplayTarget
  browser: boolean
  onTitle?: (title: string) => void
}) {
  const [run, setRun] = useState(0)
  const visible = useDocumentVisible()
  const targetKey =
    target.kind === "session" ? `${target.place}:${String(target.session)}:${String(target.tab ?? "")}` : `${target.place}:bot:${String(target.bot)}`
  if (!visible) return <div className="size-full bg-background-full" />
  return (
    <DisplayStream
      key={`${targetKey}:${String(browser)}:${String(run)}`}
      browser={browser}
      target={target}
      onStart={() => {
        setRun((count) => count + 1)
      }}
      onTitle={onTitle}
    />
  )
}

function DisplayStream({
  target,
  browser,
  onStart,
  onTitle,
}: {
  target: DisplayTarget
  browser: boolean
  onStart: () => void
  onTitle?: (title: string) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const viewer = useRef<number | null>(null)
  const size = useRef<DisplaySize | null>(null)
  const sender = useRef<ReturnType<typeof inputSender> | null>(null)
  const wheel = useRef({ x: 0, y: 0 })
  const touch = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const pressedKeys = useRef(new Map<string, number>())
  const swallowNativePaste = useRef(false)
  const onTitleRef = useRef(onTitle)
  const addressFocused = useRef(false)
  const followsSize = target.kind === "session"
  const [phase, setPhase] = useState<Phase>(() =>
    typeof VideoDecoder === "undefined" ? { kind: "unsupported" } : { kind: "connecting" },
  )
  const [control, setControl] = useState(false)
  const [held, setHeld] = useState(false)
  const [pageOnly, setPageOnly] = useState(false)
  const [address, setAddress] = useState("")
  const [viewerId, setViewerId] = useState<number | null>(null)
  const isLive = phase.kind === "live"

  useEffect(() => {
    onTitleRef.current = onTitle
  }, [onTitle])

  useEffect(() => {
    if (!isLive || viewerId === null) return
    isDisplayPageOnly(viewerId).then(setPageOnly).catch(report)
  }, [isLive, viewerId])

  const openAddress = () => {
    const id = viewer.current
    const typed = address.trim()
    if (id === null || typed === "") return
    openDisplayUrl(id, addressUrl(typed)).catch(report)
    if (control) canvas.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (typeof VideoDecoder === "undefined") return
    const decoder = decoderFor(canvas, (next) => {
      setPhase(next)
    })
    const release = () => {
      setControl(false)
      setHeld(false)
      sender.current?.clear()
      pressedKeys.current.clear()
      swallowNativePaste.current = false
      wheel.current = { x: 0, y: 0 }
      touch.current = null
    }
    sender.current = inputSender(() => viewer.current, release)
    let closed = false
    size.current = followsSize ? sizeOf(area.current) : null
    watchDisplay(target, browser, size.current, (tag, bytes) => {
      if (tag === DISPLAY_KEY || tag === DISPLAY_DELTA) decoder.decode(tag === DISPLAY_KEY, bytes)
      else if (tag === DISPLAY_LIVE) decoder.restart()
      else if (tag === DISPLAY_PAGE) {
        const page = parseDisplayPage(bytes)
        if (!page) return
        onTitleRef.current?.(page.title)
        if (page.url !== null && !addressFocused.current) setAddress(isBlankUrl(page.url) ? "" : page.url)
      }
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
        if (closed) {
          unwatchDisplay(id).catch(report)
          return
        }
        viewer.current = id
        setViewerId(id)
        const now = followsSize ? sizeOf(area.current) : null
        if (now && (now.width !== size.current?.width || now.height !== size.current.height)) {
          size.current = now
          resizeDisplay(id, now).catch(report)
        }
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
    const element = area.current
    if (!element || !followsSize) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const next = sizeOf(element)
        const id = viewer.current
        if (!next || id === null) return
        if (size.current?.width === next.width && size.current.height === next.height) return
        size.current = next
        resizeDisplay(id, next).catch(report)
      }, RESIZE_SETTLE_MS)
    })
    observer.observe(element)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [followsSize])

  useEffect(() => {
    controlStore.set(control)
    if (!control) {
      pressedKeys.current.clear()
      swallowNativePaste.current = false
      wheel.current = { x: 0, y: 0 }
      touch.current = null
      return
    }
    const onBlur = () => {
      const id = viewer.current
      setControl(false)
      if (id !== null) controlDisplay(id, false).catch(report)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return
      event.preventDefault()
      event.stopPropagation()
      if (swallowNativePaste.current) {
        swallowNativePaste.current = false
        return
      }
      const text = event.clipboardData?.getData("text/plain") ?? ""
      if (text !== "") sender.current?.send({ Text: text })
      else sender.current?.paste()
    }
    window.addEventListener("blur", onBlur)
    window.addEventListener("paste", onPaste, true)
    return () => {
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("paste", onPaste, true)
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
        if (outcome === "controlled") canvas.current?.focus({ preventScroll: true })
      })
      .catch(report)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!control) return
    event.preventDefault()
    event.stopPropagation()
    const action = keyActionOf(event, IS_MAC)
    if (!action) return
    if (action.kind === "paste") {
      swallowNativePaste.current = true
      if (!event.repeat) sender.current?.paste(PASTE_FALLBACK_KEYSYM)
      return
    }
    swallowNativePaste.current = false
    if (action.kind === "text") {
      sender.current?.send({ Text: action.text })
      return
    }
    if (event.code !== "") pressedKeys.current.set(event.code, action.keysym)
    sender.current?.send({ Key: { keysym: action.keysym, pressed: true } })
  }

  const onKeyUp = (event: React.KeyboardEvent) => {
    if (!control) return
    event.preventDefault()
    event.stopPropagation()
    if (PASTE_RESET_CODES.has(event.code)) swallowNativePaste.current = false
    if (event.code !== "") {
      const keysym = pressedKeys.current.get(event.code)
      if (keysym === undefined) return
      pressedKeys.current.delete(event.code)
      sender.current?.send({ Key: { keysym, pressed: false } })
      return
    }
    const keysym = keysymOf(event, IS_MAC)
    if (keysym !== null) sender.current?.send({ Key: { keysym, pressed: false } })
  }

  const onButton = (event: React.PointerEvent<HTMLCanvasElement>, pressed: boolean) => {
    const name = BUTTONS[event.button]
    if (!control || !name) return
    event.preventDefault()
    if (pressed) {
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const point = displayPoint(event)
    if (point) sender.current?.send({ PointerMove: point })
    sender.current?.send({ Button: { button: name, pressed } })
  }

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (control && event.pointerType === "touch") {
      event.preventDefault()
      if (touch.current) return
      event.currentTarget.focus({ preventScroll: true })
      touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
      return
    }
    onButton(event, true)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const active = touch.current
    if (event.pointerType === "touch") {
      if (!control || active?.id !== event.pointerId) return
      const delta = { x: event.clientX - active.x, y: event.clientY - active.y }
      if (!active.moved && Math.hypot(delta.x, delta.y) < TAP_SLOP_PX) return
      const point = active.moved ? null : displayPoint(event)
      if (point) sender.current?.send({ PointerMove: point })
      touch.current = { id: active.id, x: event.clientX, y: event.clientY, moved: true }
      scrollBy(-delta.x, -delta.y)
      return
    }
    const point = control ? displayPoint(event) : null
    if (point) sender.current?.send({ PointerMove: point })
  }

  const onPointerEnd = (event: React.PointerEvent<HTMLCanvasElement>, tapped: boolean) => {
    const active = touch.current
    if (event.pointerType !== "touch") {
      onButton(event, false)
      return
    }
    if (active?.id !== event.pointerId) return
    touch.current = null
    const point = tapped && control && !active.moved ? displayPoint(event) : null
    if (!point) return
    sender.current?.send({ PointerMove: point })
    sender.current?.send({ Button: { button: "Left", pressed: true } })
    sender.current?.send({ Button: { button: "Left", pressed: false } })
  }

  const onWheel = (event: React.WheelEvent) => {
    if (!control) return
    const unit = WHEEL_UNIT_PX[event.deltaMode] ?? 1
    scrollBy(event.deltaX * unit, event.deltaY * unit)
  }

  const scrollBy = (deltaX: number, deltaY: number) => {
    const total = { x: wheel.current.x + deltaX, y: wheel.current.y + deltaY }
    const notches = { x: Math.trunc(total.x / NOTCH_PX), y: Math.trunc(total.y / NOTCH_PX) }
    wheel.current = { x: total.x - notches.x * NOTCH_PX, y: total.y - notches.y * NOTCH_PX }
    for (let step = 0; step < Math.abs(notches.y); step++) sender.current?.send({ Scroll: notches.y > 0 ? "Down" : "Up" })
    for (let step = 0; step < Math.abs(notches.x); step++) sender.current?.send({ Scroll: notches.x > 0 ? "Right" : "Left" })
  }

  return (
    <div className="flex size-full flex-col bg-background-full">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-separator-border bg-background-full px-2.5">
        {pageOnly && isLive ? (
          <form
            className="min-w-0 max-w-2xl flex-1"
            onSubmit={(event) => {
              event.preventDefault()
              openAddress()
            }}
          >
            <Input
              aria-label="Address"
              fieldClassName="h-7 rounded-full"
              leadingIcon={RiGlobalLine}
              placeholder="Open a URL"
              size="small"
              value={address}
              onBlur={() => {
                addressFocused.current = false
              }}
              onChange={setAddress}
              onFocus={() => {
                addressFocused.current = true
              }}
            />
          </form>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {held ? <span className="text-caption-1-regular text-text-secondary">Another viewer has control</span> : null}
          <Button
            disabled={phase.kind !== "live"}
            size="xs"
            variant={control ? "primary" : "secondary"}
            onClick={toggleControl}
          >
            {control ? "Release control" : "Take control"}
          </Button>
        </div>
      </div>
      <div ref={area} className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvas}
          className={cx("size-full object-contain object-top outline-none", control && "touch-none")}
          tabIndex={0}
          onContextMenu={(event) => {
            if (control) event.preventDefault()
          }}
          onCompositionEnd={(event) => {
            if (control && event.data !== "") sender.current?.send({ Text: event.data })
          }}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerCancel={(event) => {
            onPointerEnd(event, false)
          }}
          onPointerUp={(event) => {
            onPointerEnd(event, true)
          }}
          onWheel={onWheel}
        />
        <Overlay phase={phase} onStart={onStart} />
      </div>
    </div>
  )
}
