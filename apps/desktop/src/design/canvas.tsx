import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import type { PlaceId } from "@/lib/ipc"

import { Camera, clamp, toWorld, zoomAround, type Cam } from "./camera"
import { FramePins } from "./comments"
import { cursorFor } from "./cursors"
import { Edges, EdgeLabels, NodeLayer, Regions } from "./nodes"
import {
  cancelDraft,
  clearSelection,
  designStore,
  openThread,
  revealNode,
  selectFrame,
  selectFrames,
  setDetail,
  setMode,
  startPin,
  toggleMinimap,
  togglePalette,
} from "./store"
import { allNodes, boundsOf, buildView, framesIn, normalizeRect } from "./view"
import type { Journey, JourneyNode, Rect, Theme } from "./types"

export const camera = new Camera()

const TAP_SLOP = 4
const TOUCH_SLOP = 8
const DOUBLE_TAP_MS = 320

export function focusNode(journey: Journey, id: string) {
  revealNode(id)
  const node = allNodes(journey).find((item) => item.id === id)
  if (node !== undefined) camera.focus({ x: node.x - 40, y: node.y - 40, width: node.width + 80, height: node.height + 80 })
}

export function editable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
}

type Pending = { kind: "pending"; id: number; x0: number; y0: number; frame: string | null; additive: boolean; touch: boolean }
type Pan = { kind: "pan"; id: number; x0: number; y0: number; cam: Cam; samples: [number, number, number][] }
type Marquee = { kind: "marquee"; id: number; x0: number; y0: number; additive: boolean; base: readonly string[] }
type Pinch = { kind: "pinch"; ids: [number, number]; distance: number; mid: [number, number]; cam: Cam }
type Gesture = Pending | Pan | Marquee | Pinch

function velocity(samples: readonly [number, number, number][]): [number, number] {
  const last = samples.at(-1)
  const first = samples.find((sample) => last !== undefined && last[0] - sample[0] <= 80)
  if (last === undefined || first === undefined || last[0] - first[0] < 8) return [0, 0]
  const dt = last[0] - first[0]
  return [(last[1] - first[1]) / dt, (last[2] - first[2]) / dt]
}

export function JourneyCanvas({ place, journey, theme }: { place: PlaceId; journey: Journey; theme: Theme }) {
  const mode = designStore.use((state) => state.mode)
  const selectionList = designStore.use((state) => state.selection)
  const expandedList = designStore.use((state) => state.expanded)
  const comments = designStore.use((state) => state.comments)
  const draft = designStore.use((state) => state.draft)
  const thread = designStore.use((state) => state.thread)
  const showResolved = designStore.use((state) => state.showResolved)
  const viewport = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const [panning, setPanning] = useState<"idle" | "ready" | "active">("idle")
  const [marquee, setMarquee] = useState<Rect | null>(null)
  const expanded = useMemo(() => new Set(expandedList), [expandedList])
  const selection = useMemo(() => new Set(selectionList), [selectionList])
  const view = useMemo(() => buildView(journey, expanded), [journey, expanded])
  const [seen, setSeen] = useState<{ list: readonly string[]; journey: number }>({ list: expandedList, journey: journey.id })
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
  if (seen.list !== expandedList || seen.journey !== journey.id) {
    const added = seen.journey === journey.id ? expandedList.filter((id) => !seen.list.includes(id)) : []
    setSeen({ list: expandedList, journey: journey.id })
    setFresh(new Set(journey.branches.filter((branch) => added.includes(branch.id)).flatMap((branch) => branch.nodes.map((node) => node.id))))
  }

  useLayoutEffect(() => {
    const element = world.current
    if (element === null) return
    const apply = (cam: Cam) => {
      element.style.transform = `matrix(${String(cam.scale)}, 0, 0, ${String(cam.scale)}, ${String(cam.x)}, ${String(cam.y)})`
      element.style.setProperty("--inv", String(1 / cam.scale))
    }
    apply(camera.cam)
    return camera.subscribe(apply)
  }, [])

  useLayoutEffect(() => {
    const element = viewport.current
    if (element === null) return
    const measure = () => {
      camera.viewport = { width: element.clientWidth, height: element.clientHeight }
      if (camera.following) camera.fit(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      camera.stop()
    }
  }, [])

  const nodes = useRef(view.nodes)
  useLayoutEffect(() => {
    camera.view = { width: view.width, height: view.height }
    nodes.current = view.nodes
  }, [view])

  useLayoutEffect(() => {
    camera.fit(false)
  }, [journey.id])

  useEffect(() => {
    if (fresh.size === 0) return
    const nodes = view.nodes.filter((node) => fresh.has(node.id))
    const box = boundsOf(nodes)
    if (box !== null) camera.focus({ x: box.x - 60, y: box.y - 100, width: box.width + 120, height: box.height + 160 })
  }, [fresh, view])

  useEffect(() => {
    const element = viewport.current
    if (element === null) return
    const pointers = new Map<number, [number, number]>()
    let gesture: Gesture | null = null
    let space = false
    let lastTap: { frame: string; at: number } | null = null
    let settleTimer = 0
    const local = (clientX: number, clientY: number): [number, number] => {
      const rect = element.getBoundingClientRect()
      return [clientX - rect.left, clientY - rect.top]
    }
    const startPan = (id: number, x: number, y: number) => {
      gesture = { kind: "pan", id, x0: x, y0: y, cam: camera.cam, samples: [[performance.now(), x, y]] }
      camera.stop()
      setPanning("active")
    }
    const startPinch = () => {
      const [a, b] = [...pointers.entries()]
      if (a === undefined || b === undefined) return
      camera.stop()
      gesture = { kind: "pinch", ids: [a[0], b[0]], distance: Math.max(1, Math.hypot(a[1][0] - b[1][0], a[1][1] - b[1][1])), mid: [(a[1][0] + b[1][0]) / 2, (a[1][1] + b[1][1]) / 2], cam: camera.cam }
      setMarquee(null)
    }
    const click = (pending: Pending, clientX: number, clientY: number) => {
      const state = designStore.get()
      if (pending.frame === null) {
        if (state.mode === "select" && !pending.additive) clearSelection()
        else {
          cancelDraft()
          openThread(null)
        }
        return
      }
      const now = performance.now()
      if (lastTap !== null && lastTap.frame === pending.frame && now - lastTap.at < DOUBLE_TAP_MS) {
        lastTap = null
        cancelDraft()
        setDetail(pending.frame)
        return
      }
      lastTap = { frame: pending.frame, at: now }
      if (state.mode === "select") {
        selectFrame(pending.frame, pending.additive || pending.touch)
        return
      }
      const shot = element.querySelector(`[data-shot="${CSS.escape(pending.frame)}"]`)
      if (shot === null) return
      const rect = shot.getBoundingClientRect()
      startPin(pending.frame, ((clientX - rect.left) / rect.width) * 100, ((clientY - rect.top) / rect.height) * 100)
    }
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("[data-ujr-ui]") != null) return
      if (event.pointerType === "mouse" && event.button !== 0 && event.button !== 1) return
      event.preventDefault()
      element.setPointerCapture(event.pointerId)
      const [x, y] = local(event.clientX, event.clientY)
      pointers.set(event.pointerId, [x, y])
      if (pointers.size === 2) {
        startPinch()
        return
      }
      if (pointers.size > 2) return
      if (event.button === 1 || space) {
        startPan(event.pointerId, x, y)
        return
      }
      const frame = target?.closest<HTMLElement>("[data-shot]")?.dataset.shot ?? null
      gesture = { kind: "pending", id: event.pointerId, x0: x, y0: y, frame, additive: event.shiftKey || event.metaKey, touch: event.pointerType !== "mouse" }
    }
    const move = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return
      if (event.pointerType === "mouse" && event.buttons === 0) {
        end(event)
        return
      }
      const [x, y] = local(event.clientX, event.clientY)
      pointers.set(event.pointerId, [x, y])
      const current = gesture
      if (current === null) return
      if (current.kind === "pinch") {
        const a = pointers.get(current.ids[0])
        const b = pointers.get(current.ids[1])
        if (a === undefined || b === undefined) return
        const distance = Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))
        const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        const zoomed = zoomAround(current.cam, current.cam.scale * (distance / current.distance), current.mid[0], current.mid[1])
        camera.pinchTo({ ...zoomed, x: zoomed.x + mid[0] - current.mid[0], y: zoomed.y + mid[1] - current.mid[1] })
        return
      }
      if (event.pointerId !== current.id) return
      if (current.kind === "pending") {
        const slop = current.touch ? TOUCH_SLOP : TAP_SLOP
        if (Math.hypot(x - current.x0, y - current.y0) < slop) return
        if (designStore.get().mode === "select" && !current.touch) {
          gesture = { kind: "marquee", id: current.id, x0: current.x0, y0: current.y0, additive: current.additive, base: current.additive ? designStore.get().selection : [] }
        } else {
          startPan(current.id, current.x0, current.y0)
        }
        move(event)
        return
      }
      if (current.kind === "pan") {
        current.samples.push([performance.now(), x, y])
        if (current.samples.length > 12) current.samples.shift()
        camera.dragTo(current.cam.x + x - current.x0, current.cam.y + y - current.y0)
        return
      }
      const screen = normalizeRect([current.x0, current.y0], [x, y])
      setMarquee(screen)
      const [wx0, wy0] = toWorld(camera.cam, screen.x, screen.y)
      const area = { x: wx0, y: wy0, width: screen.width / camera.cam.scale, height: screen.height / camera.cam.scale }
      selectFrames([...current.base, ...framesIn(nodes.current, area)], false)
    }
    const end = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId)
      const current = gesture
      if (current === null) return
      if (current.kind === "pinch") {
        const [rest] = [...pointers.entries()]
        if (rest === undefined) {
          gesture = null
          camera.settle()
        } else startPan(rest[0], rest[1][0], rest[1][1])
        return
      }
      if (event.pointerId !== current.id) return
      gesture = null
      if (current.kind === "pending") {
        if (event.type === "pointerup") click(current, event.clientX, event.clientY)
      } else if (current.kind === "pan") {
        setPanning(space ? "ready" : "idle")
        const [vx, vy] = velocity(current.samples)
        camera.release(vx, vy)
      } else setMarquee(null)
    }
    const wheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("[data-ujr-ui]") != null) return
      event.preventDefault()
      const scale = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? element.clientHeight * 0.85 : 1
      const [x, y] = local(event.clientX, event.clientY)
      if (event.ctrlKey || event.metaKey) {
        const discrete = event.deltaMode !== 0 || (Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 50)
        const factor = Math.exp(-clamp(event.deltaY * scale, -240, 240) * (discrete ? 0.0025 : 0.008))
        camera.zoomTo(camera.cam.scale * factor, x, y, discrete)
        return
      }
      const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
      const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY
      camera.panBy(dx * scale, dy * scale)
      clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        camera.settle()
      }, 140)
    }
    let gestureScale = 1
    const safari = (event: Event) => {
      event.preventDefault()
      const scale = (event as Event & { scale?: number }).scale ?? 1
      if (event.type === "gesturestart") gestureScale = 1
      else if (event.type === "gesturechange") {
        const point = event as Event & { clientX?: number; clientY?: number }
        const [x, y] = local(point.clientX ?? 0, point.clientY ?? 0)
        camera.zoomTo(camera.cam.scale * (scale / gestureScale), x, y, false)
        gestureScale = scale
      }
    }
    const key = (event: KeyboardEvent) => {
      const state = designStore.get()
      if (editable(event.target) || state.detail !== null || state.palette) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        togglePalette(true)
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const step = event.shiftKey ? 240 : 80
      const actions: Record<string, () => void> = {
        c: () => {
          setMode("comment")
        },
        v: () => {
          setMode("select")
        },
        "/": () => {
          togglePalette(true)
        },
        m: toggleMinimap,
        "0": () => {
          camera.fit()
        },
        "1": () => {
          camera.resetZoom()
        },
        "+": () => {
          camera.zoomStep(1)
        },
        "=": () => {
          camera.zoomStep(1)
        },
        "-": () => {
          camera.zoomStep(-1)
        },
        ArrowLeft: () => {
          camera.panBy(-step, 0)
        },
        ArrowRight: () => {
          camera.panBy(step, 0)
        },
        ArrowUp: () => {
          camera.panBy(0, -step)
        },
        ArrowDown: () => {
          camera.panBy(0, step)
        },
        Escape: () => {
          if (state.draft !== null) cancelDraft()
          else if (state.thread !== null) openThread(null)
          else clearSelection()
        },
      }
      if (event.key === " ") {
        if (event.target instanceof Element && event.target.closest("button, a, select, [role=button]") !== null) return
        event.preventDefault()
        if (!space) {
          space = true
          if (gesture?.kind !== "pan") setPanning("ready")
        }
        return
      }
      const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key]
      if (action === undefined) return
      event.preventDefault()
      action()
    }
    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== " ") return
      space = false
      if (gesture?.kind !== "pan") setPanning("idle")
    }
    const blur = () => {
      space = false
      pointers.clear()
      gesture = null
      setMarquee(null)
      setPanning("idle")
      camera.settle()
    }
    element.addEventListener("pointerdown", down)
    element.addEventListener("pointermove", move)
    element.addEventListener("pointerup", end)
    element.addEventListener("pointercancel", end)
    element.addEventListener("wheel", wheel, { passive: false })
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.addEventListener(type, safari, { passive: false })
    window.addEventListener("keydown", key)
    window.addEventListener("keyup", keyUp)
    window.addEventListener("blur", blur)
    return () => {
      clearTimeout(settleTimer)
      element.removeEventListener("pointerdown", down)
      element.removeEventListener("pointermove", move)
      element.removeEventListener("pointerup", end)
      element.removeEventListener("pointercancel", end)
      element.removeEventListener("wheel", wheel)
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.removeEventListener(type, safari)
      window.removeEventListener("keydown", key)
      window.removeEventListener("keyup", keyUp)
      window.removeEventListener("blur", blur)
    }
  }, [])

  const overlay = useCallback(
    (node: JourneyNode) => (
      <FramePins
        comments={comments}
        draft={draft?.kind === "pin" && draft.nodeId === node.id ? draft : null}
        node={node}
        showResolved={showResolved}
        thread={thread}
      />
    ),
    [comments, draft, thread, showResolved],
  )

  return (
    <div
      ref={viewport}
      aria-label={`${journey.title} canvas`}
      className={`ujr-viewport is-${mode}-mode`}
      data-canvas=""
      data-mode={mode}
      data-panning={panning}
      role="application"
      style={{ cursor: cursorFor(mode, theme, panning) }}
    >
      <div ref={world} className="ujr-world" style={{ width: view.width, height: view.height }}>
        <Regions view={view} />
        <Edges view={view} />
        <NodeLayer expanded={expanded} fresh={fresh} journey={journey} overlay={overlay} place={place} selection={selection} theme={theme} view={view} />
        <EdgeLabels view={view} />
      </div>
      {marquee === null ? null : <div className="ujr-marquee" data-marquee="" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
    </div>
  )
}
