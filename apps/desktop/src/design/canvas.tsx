import { RiPlayFill } from "@remixicon/react"
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { cx } from "@/utils/cx"

import { AgentEditOverlay } from "./agent-edit-overlay"
import { cull, rankByDistance, toWorld, visibleWorld, zoomAt, type Camera, type Culled } from "./camera"
import { frameQueue } from "./frame-queue"
import { setLiveRanks } from "./live-slots"
import { HANDLES, rectFromPoints, resize, round, type Handle } from "./geometry"
import { NodeView } from "./node-view"
import { DEFAULT_SIZES, newNode } from "./presets"
import { snap, type Guide } from "./snap"
import { beginResizeDom, labelTransform, labelWidth, paintResizeDom, restoreResizeDom, syncResizeDom, type ResizeDom } from "./resize-dom"
import { SpatialGrid } from "./spatial"
import { stopMotion } from "./motion-runtime"
import { commit, designStore, ensurePages, select, setEditing, setTool, type PageEntry, type Tool } from "./store"
import { tokenStyle } from "./tokens"
import { absoluteRect, childrenOf, inAutoLayout, selectable, unionRect } from "./tree"
import { breakpointLabel, type DesignNode, type PageSummary, type Rect } from "./types"
import { breakpointSize } from "./presets"
import { cameraStore, fitRect, moveCamera, previewStore, setViewportSize } from "./viewport"
import { editPointerDown, editPointerMove, editPointerUp, enterVectorEdit, exitVectorEdit, finishPen, movePen, releasePen, startPen, vectorStore, VectorOverlay } from "./vector-editor"
import { scaleVector } from "./vector-math"

export const LOW_FX_ZOOM = 0.5
const FX_RULE = "[data-design-world][data-low-fx] [data-fx]{filter:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;mix-blend-mode:normal!important}"

export const MOUNT_BUDGET = 9000
export const OVERVIEW_BUDGET = 1200
export const NEW_PAGES_PER_FRAME = 4
const DRAG_THRESHOLD = 3
const SKELETON_HINTS = 24
const SNAP_PX = 6

type Draft = { rects?: Rect[]; guides?: Guide[]; marquee?: Rect; create?: Rect; size?: Rect }

type Gesture =
  | { kind: "pan"; x: number; y: number; camera: Camera }
  | { kind: "marquee"; page: number; scope: string | null; origin: { x: number; y: number }; additive: boolean; moved: boolean }
  | {
      kind: "move"
      page: number
      origin: { x: number; y: number }
      nodes: DesignNode[]
      starts: Rect[]
      union: Rect
      targets: Rect[]
      elements: HTMLElement[]
      moved: boolean
      offset: { x: number; y: number }
    }
  | { kind: "resize"; page: number; node: DesignNode; handle: Handle; origin: { x: number; y: number }; abs: Rect; dom: ResizeDom; guard: MutationObserver | null; flex: boolean; next: Rect }
  | { kind: "create"; page: number; tool: Exclude<Tool, "select" | "hand" | "pen">; parent: DesignNode | null; parentAbs: Rect; origin: { x: number; y: number }; current: { x: number; y: number } }
  | { kind: "pen" }
  | { kind: "vector" }

export function applyCameraStyle(world: HTMLElement, labels: HTMLElement, camera: Camera) {
  world.style.transform = `translate3d(${String(camera.x)}px, ${String(camera.y)}px, 0) scale(${String(camera.zoom)})`
  world.style.setProperty("--inv-zoom", String(1 / camera.zoom))
  const low = camera.zoom < LOW_FX_ZOOM
  if (low !== world.hasAttribute("data-low-fx")) world.toggleAttribute("data-low-fx", low)
  labels.style.setProperty("--zoom", String(camera.zoom))
  labels.style.setProperty("--cam-x", `${String(camera.x)}px`)
  labels.style.setProperty("--cam-y", `${String(camera.y)}px`)
}

function rectStyle({ x, y, width, height }: Rect): React.CSSProperties {
  return { left: x, top: y, width, height }
}

function labelPosition(x: number, y: number, width: number): React.CSSProperties {
  return {
    transform: labelTransform(x, y),
    width: labelWidth(width),
  }
}

function sameCull(a: Culled, b: Culled): boolean {
  return a.full.join(",") === b.full.join(",") && a.placeholders.join(",") === b.placeholders.join(",")
}

const FrameLabel = memo(function FrameLabel({ node, page, selected }: { node: DesignNode; page: number; selected: boolean }) {
  return (
    <div className="@container pointer-events-none absolute top-0 left-0 overflow-hidden" data-frame-label={node.id} data-label-page={page} style={labelPosition(node.x, node.y, node.width)}>
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap select-none">
        <span className={cx("pointer-events-auto min-w-0 truncate text-caption-1-medium", selected ? "text-accent-500" : "text-text-secondary")}>{node.name}</span>
        {node.frame !== null ? (
          <span className="pointer-events-auto shrink-0 rounded-md bg-background-tertiary-default px-1.5 py-px text-caption-2-medium text-text-secondary @max-[219px]:hidden" data-frame-badge="">
            {breakpointLabel(node.frame.breakpoint)} {Math.round(node.width)}×{Math.round(node.height)}
          </span>
        ) : null}
        <button
          aria-label={`Preview ${node.name}`}
          className="pointer-events-auto flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-background-tertiary-default hover:text-foreground-icon-primary @max-[129px]:hidden"
          data-play={node.id}
          type="button"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={() => {
            previewStore.set({ page, frame: node.id })
          }}
        >
          <RiPlayFill aria-hidden size={12} />
        </button>
      </div>
    </div>
  )
})

const PageLayer = memo(function PageLayer({ summary, entry, live }: { summary: PageSummary; entry: PageEntry; live: boolean }) {
  return (
    <div className="absolute top-0 left-0" data-page-id={summary.id}>
      {childrenOf(entry.index, null).map((node) => (
        <NodeView key={node.id} slot={null} index={entry.index} live={live} node={node} page={summary.id} />
      ))}
    </div>
  )
})

const FrameLabels = memo(function FrameLabels({ summary, entry, selection }: { summary: PageSummary; entry: PageEntry; selection: readonly string[] }) {
  return childrenOf(entry.index, null)
    .filter((node) => node.kind === "frame" && node.visible)
    .map((node) => <FrameLabel key={node.id} node={node} page={summary.id} selected={selection.includes(node.id)} />)
})

const Placeholder = memo(function Placeholder({ summary, entry }: { summary: PageSummary; entry: PageEntry | undefined }) {
  if (summary.bounds === null) return null
  const frames = entry === undefined ? [] : childrenOf(entry.index, null).filter((node) => node.visible)
  if (frames.length === 0) {
    return <div className="absolute bg-background-primary-default" data-page-placeholder={summary.id} style={rectStyle(summary.bounds)} />
  }
  return (
    <div className="absolute top-0 left-0" data-page-placeholder={summary.id}>
      {frames.map((node) => (
        <div key={node.id} className="absolute overflow-hidden" style={{ left: node.x, top: node.y, width: node.width, height: node.height, background: node.style.fill ?? "var(--color-background-primary-default)", borderRadius: node.style.radius }}>
          {node.kind === "frame" && entry !== undefined
            ? childrenOf(entry.index, node.id)
                .filter((child) => child.visible)
                .slice(0, SKELETON_HINTS)
                .map((child) => <div key={child.id} className="absolute bg-text-primary/8" data-skeleton-hint="" style={{ left: child.x, top: child.y, width: child.width, height: child.height, borderRadius: child.kind === "ellipse" ? "50%" : child.style.radius, opacity: child.style.opacity }} />)
            : null}
        </div>
      ))}
    </div>
  )
})

const PlaceholderLabel = memo(function PlaceholderLabel({ summary }: { summary: PageSummary }) {
  if (summary.bounds === null) return null
  const { x, y, width } = summary.bounds
  return (
    <span
      className="absolute top-0 left-0 truncate pb-1 text-caption-1-medium whitespace-nowrap text-text-secondary"
      data-placeholder-label={summary.id}
      style={{ ...labelPosition(x, y, width), opacity: `clamp(0, calc((${String(width)} * var(--zoom) - 48) / 24), 1)` }}
    >
      {summary.name}
    </span>
  )
})

function SelectionOverlay({ worldRef, page, selection, entry, draft, single, mounted, layoutKey }: { worldRef: React.RefObject<HTMLDivElement | null>; page: number | null; selection: readonly string[]; entry: PageEntry | undefined; draft: Draft | null; single: DesignNode | null; mounted: boolean; layoutKey: unknown }) {
  const boxes = useRef<(HTMLDivElement | null)[]>([])
  const handles = useRef<HTMLDivElement>(null)
  const ids = useMemo(() => (page === null || entry === undefined ? [] : selection.filter((id) => entry.index.byId.has(id))), [entry, page, selection])
  useLayoutEffect(() => {
    const world = worldRef.current
    if (world === null) return
    const zoom = cameraStore.get().zoom
    const origin = world.getBoundingClientRect()
    const rects = draft?.rects ?? ids.map((id) => {
      const element = world.querySelector<HTMLElement>(`[data-page-id="${String(page)}"] [data-node-id="${id}"]`)
      if (element === null) return null
      const box = element.getBoundingClientRect()
      return { x: (box.left - origin.left) / zoom, y: (box.top - origin.top) / zoom, width: box.width / zoom, height: box.height / zoom }
    })
    rects.forEach((rect, at) => {
      const box = boxes.current[at]
      if (box === null || box === undefined) return
      box.style.display = rect === null ? "none" : "block"
      if (rect === null) return
      box.style.left = `${String(rect.x)}px`
      box.style.top = `${String(rect.y)}px`
      box.style.width = `${String(rect.width)}px`
      box.style.height = `${String(rect.height)}px`
    })
    const first = rects[0]
    if (handles.current !== null && first !== null && first !== undefined) {
      handles.current.style.left = `${String(first.x)}px`
      handles.current.style.top = `${String(first.y)}px`
      handles.current.style.width = `${String(first.width)}px`
      handles.current.style.height = `${String(first.height)}px`
    }
  }, [draft, ids, page, single, worldRef, mounted, layoutKey])
  return (
    <>
      {ids.map((id, at) => (
        <div
          key={id}
          ref={(element) => {
            boxes.current[at] = element
          }}
          className="pointer-events-none absolute shadow-[0_0_0_calc(1.5px*var(--inv-zoom))_var(--color-accent-500)]"
          data-selection-box={id}
        />
      ))}
      {single !== null && ids.length === 1 && !single.locked ? (
        <div ref={handles} className="pointer-events-none absolute" data-selection-handles="">
          {HANDLES.map((handle) => (
            <div
              key={handle}
              className="pointer-events-auto absolute size-[calc(8px*var(--inv-zoom))] rounded-[calc(2px*var(--inv-zoom))] bg-white shadow-[0_0_0_calc(1.5px*var(--inv-zoom))_var(--color-accent-500)]"
              data-handle={handle}
              style={{
                left: handle.includes("w") ? 0 : handle.includes("e") ? "100%" : "50%",
                top: handle.includes("n") ? 0 : handle.includes("s") ? "100%" : "50%",
                transform: "translate(-50%, -50%)",
                cursor: `${handle === "n" || handle === "s" ? "ns" : handle === "e" || handle === "w" ? "ew" : handle === "nw" || handle === "se" ? "nwse" : "nesw"}-resize`,
              }}
            />
          ))}
        </div>
      ) : null}
      {draft?.size !== undefined ? (
        <div className="pointer-events-none absolute" style={{ left: draft.size.x, top: draft.size.y + draft.size.height }}>
          <span className="absolute top-0 left-0 rounded-md bg-accent-500 px-1.5 py-0.5 text-caption-2-medium whitespace-nowrap text-white" style={{ transform: "scale(var(--inv-zoom)) translateY(6px)", transformOrigin: "0 0" }}>
            {Math.round(draft.size.width)} × {Math.round(draft.size.height)}
          </span>
        </div>
      ) : null}
    </>
  )
}

function Guides({ draft }: { draft: Draft | null }) {
  return (
    <>
      {(draft?.guides ?? []).map((guide, at) => (
        <div
          key={at}
          className="pointer-events-none absolute bg-[#ff3d71]"
          data-snap-guide={guide.axis}
          style={
            guide.axis === "x"
              ? { left: guide.at, top: guide.from, height: guide.to - guide.from, width: "calc(1px * var(--inv-zoom))" }
              : { top: guide.at, left: guide.from, width: guide.to - guide.from, height: "calc(1px * var(--inv-zoom))" }
          }
        />
      ))}
      {draft?.marquee !== undefined ? <div className="pointer-events-none absolute bg-accent-500/8 shadow-[0_0_0_calc(1px*var(--inv-zoom))_var(--color-accent-500)]" data-marquee="" style={rectStyle(draft.marquee)} /> : null}
      {draft?.create !== undefined ? <div className="pointer-events-none absolute shadow-[0_0_0_calc(1.5px*var(--inv-zoom))_var(--color-accent-500)]" data-create-draft="" style={rectStyle(draft.create)} /> : null}
    </>
  )
}


function closestData(target: EventTarget | null, attribute: string): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(`[${attribute}]`) : null
}

export function Canvas({ readOnly = false }: { readOnly?: boolean }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const labelsRef = useRef<HTMLDivElement>(null)
  const pages = designStore.use((state) => state.pages)
  const cache = designStore.use((state) => state.cache)
  const activePage = designStore.use((state) => state.activePage)
  const selection = designStore.use((state) => state.selection)
  const tool = designStore.use((state) => state.tool)
  const theme = designStore.use((state) => state.project?.settings.theme ?? "light")
  const projectId = designStore.use((state) => state.project?.id ?? null)
  const tokenSet = designStore.use((state) => state.project?.settings.tokens)
  const tokens = useMemo(() => (tokenSet === undefined ? undefined : tokenStyle(tokenSet)), [tokenSet])
  const [culled, setCulled] = useState<Culled>({ full: [], placeholders: [], deferred: false })
  const [draft, setDraft] = useState<Draft | null>(null)
  const [panning, setPanning] = useState(false)
  const grid = useMemo(() => {
    const index = new SpatialGrid<number>()
    for (const page of pages) if (page.bounds !== null) index.insert(page.id, page.bounds)
    return index
  }, [pages])
  const byId = useMemo(() => new Map(pages.map((page) => [page.id, page])), [pages])
  const live = useRef({
    grid,
    byId,
    culled,
    frame: 0,
    camera: frameQueue<Camera>((camera) => {
      moveCamera(camera)
    }),
    paint: frameQueue<() => void>((paint) => {
      paint()
    }),
    schedule: null as (() => void) | null,
    gesture: null as Gesture | null,
    space: false,
    pointers: new Map<number, { x: number; y: number }>(),
    pinch: null as { distance: number; center: { x: number; y: number } } | null,
  })

  useEffect(() => {
    live.current.grid = grid
    live.current.byId = byId
    live.current.culled = culled
  })

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const world = worldRef.current
    const labels = labelsRef.current
    if (viewport === null || world === null || labels === null) return
    const state = live.current
    const recull = () => {
      state.frame = 0
      const camera = cameraStore.get()
      const size = { width: viewport.clientWidth, height: viewport.clientHeight }
      const candidates = state.grid
        .query(visibleWorld(camera, size))
        .map((id) => state.byId.get(id))
        .filter((page): page is PageSummary => page?.bounds != null)
        .map((page) => ({ id: page.id, bounds: page.bounds as Rect, nodeCount: page.nodeCount }))
      const next = cull(candidates, camera, size, { budget: MOUNT_BUDGET, overviewBudget: OVERVIEW_BUDGET, newPerFrame: NEW_PAGES_PER_FRAME }, state.culled.full)
      setLiveRanks(rankByDistance(candidates, camera, size))
      if (!sameCull(next, state.culled)) {
        state.culled = next
        setCulled(next)
      }
      if (next.deferred) state.frame = requestAnimationFrame(recull)
    }
    const schedule = () => {
      if (state.frame === 0) state.frame = requestAnimationFrame(recull)
    }
    state.schedule = schedule
    const onCamera = () => {
      applyCameraStyle(world, labels, cameraStore.get())
      schedule()
    }
    const observer = new ResizeObserver(() => {
      setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight })
      schedule()
    })
    observer.observe(viewport)
    setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight })
    applyCameraStyle(world, labels, cameraStore.get())
    schedule()
    const stop = cameraStore.subscribe(onCamera)
    return () => {
      stop()
      observer.disconnect()
      cancelAnimationFrame(state.frame)
      state.frame = 0
      state.schedule = null
      state.camera.cancel()
      state.paint.cancel()
    }
  }, [])

  useEffect(() => {
    live.current.schedule?.()
  }, [grid])

  const selectionKey = selection.join(",")
  useEffect(() => {
    const edit = vectorStore.get().edit
    if (edit !== null && (edit.page !== activePage || !designStore.get().selection.includes(edit.node))) exitVectorEdit()
    stopMotion()
  }, [activePage, selectionKey])

  useEffect(() => stopMotion, [])

  useEffect(() => {
    if (tool !== "pen" && vectorStore.get().pen !== null) finishPen(false)
  }, [tool])

  const fittedFor = useRef<number | null>(null)
  useEffect(() => {
    if (projectId === null || fittedFor.current === projectId) return
    const first = pages.find((page) => page.id === activePage) ?? pages[0]
    if (first?.bounds == null) return
    fittedFor.current = projectId
    fitRect(first.bounds, false)
  }, [projectId, pages, activePage])

  useEffect(() => {
    const missing = culled.full.filter((id) => !cache.has(id))
    if (missing.length === 0) return
    const timer = window.setTimeout(() => {
      void ensurePages(missing)
    }, 60)
    return () => {
      clearTimeout(timer)
    }
  }, [culled, cache])

  useEffect(() => {
    const viewport = viewportRef.current
    if (viewport === null) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = viewport.getBoundingClientRect()
      live.current.camera.push((pending) => {
        const camera = pending ?? cameraStore.get()
        if (event.ctrlKey || event.metaKey) {
          const delta = Math.max(-60, Math.min(60, event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY))
          return zoomAt(camera, event.clientX - box.left, event.clientY - box.top, Math.exp(-delta * 0.01))
        }
        const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
        const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY
        return { ...camera, x: camera.x - dx, y: camera.y - dy }
      })
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || editableTarget(event.target)) return
      live.current.space = event.type === "keydown"
      setPanning(event.type === "keydown")
      if (event.type === "keydown") event.preventDefault()
    }
    viewport.addEventListener("wheel", onWheel, { passive: false })
    window.addEventListener("keydown", onKey)
    window.addEventListener("keyup", onKey)
    return () => {
      viewport.removeEventListener("wheel", onWheel)
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("keyup", onKey)
    }
  }, [])

  const worldPoint = (clientX: number, clientY: number) => {
    const box = viewportRef.current?.getBoundingClientRect()
    return toWorld(cameraStore.get(), clientX - (box?.left ?? 0), clientY - (box?.top ?? 0))
  }

  const pageAt = (target: EventTarget | null, point: { x: number; y: number }): number | null => {
    const element = closestData(target, "data-page-id") ?? closestData(target, "data-label-page")
    const fromElement = element?.dataset.pageId ?? element?.dataset.labelPage
    if (fromElement !== undefined) return Number(fromElement)
    const hit = live.current.grid.query({ x: point.x, y: point.y, width: 0, height: 0 })[0]
    return hit ?? designStore.get().activePage ?? pages[0]?.id ?? null
  }

  const frameLabel = (page: number, id: string) => viewportRef.current?.querySelector<HTMLElement>(`[data-label-page="${String(page)}"][data-frame-label="${id}"]`) ?? null

  const startMove = (page: number, ids: readonly string[], origin: { x: number; y: number }) => {
    const entry = designStore.get().cache.get(page)
    const world = worldRef.current
    if (entry === undefined || world === null) return
    const chosen = new Set(ids)
    const nodes = ids
      .map((id) => entry.index.byId.get(id))
      .filter((node): node is DesignNode => node !== undefined && !node.locked && !inAutoLayout(entry.index, node))
      .filter((node) => !nodesAbove(entry, node).some((parent) => chosen.has(parent)))
    if (nodes.length === 0) return
    const starts = nodes.map((node) => absoluteRect(entry.index, node.id) as Rect)
    const union = unionRect(starts) as Rect
    const first = nodes[0] as DesignNode
    const parent = first.parent === null ? null : entry.index.byId.get(first.parent)
    const moving = new Set(nodes.map((node) => node.id))
    const targets = childrenOf(entry.index, first.parent)
      .filter((node) => !moving.has(node.id) && node.visible)
      .map((node) => absoluteRect(entry.index, node.id) as Rect)
    if (parent !== undefined && parent !== null) targets.push(absoluteRect(entry.index, parent.id) as Rect)
    const elements = nodes
      .map((node) => world.querySelector<HTMLElement>(`[data-page-id="${String(page)}"] [data-node-id="${node.id}"]`))
      .concat(nodes.map((node) => frameLabel(page, node.id)))
      .filter((element): element is HTMLElement => element !== null)
    live.current.gesture = { kind: "move", page, origin, nodes, starts, union, targets, elements, moved: false, offset: { x: 0, y: 0 } }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = live.current
    if (event.pointerType === "touch") {
      state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      event.currentTarget.setPointerCapture(event.pointerId)
      if (state.pointers.size === 2) {
        const [a, b] = [...state.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
        abortGesture(state.gesture)
        state.paint.cancel()
        state.gesture = null
        state.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
        setDraft(null)
        return
      }
      if (readOnly || tool === "hand") {
        state.gesture = { kind: "pan", x: event.clientX, y: event.clientY, camera: cameraStore.get() }
        return
      }
    }
    if (event.button === 1 || (event.button === 0 && (tool === "hand" || state.space || readOnly))) {
      event.preventDefault()
      stopMotion()
      event.currentTarget.setPointerCapture(event.pointerId)
      state.gesture = { kind: "pan", x: event.clientX, y: event.clientY, camera: cameraStore.get() }
      setPanning(true)
      return
    }
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    stopMotion()
    const point = worldPoint(event.clientX, event.clientY)
    if (editPointerDown(event.target, point)) {
      state.gesture = { kind: "vector" }
      return
    }
    const handle = closestData(event.target, "data-handle")?.dataset.handle as Handle | undefined
    const store = designStore.get()
    if (handle !== undefined && store.activePage !== null) {
      const entry = store.cache.get(store.activePage)
      const node = entry?.index.byId.get(store.selection[0] ?? "")
      if (entry !== undefined && node !== undefined) {
        const element = worldRef.current?.querySelector<HTMLElement>(`[data-page-id="${String(store.activePage)}"] [data-node-id="${node.id}"]`) ?? null
        const flex = inAutoLayout(entry.index, node)
        const label = frameLabel(store.activePage, node.id)
        const dom = beginResizeDom(element, label, flex)
        const guard = typeof MutationObserver === "function" ? new MutationObserver(() => {
          syncResizeDom(dom)
        }) : null
        for (const target of [element, label]) if (target !== null) guard?.observe(target, { attributes: true, attributeFilter: ["style"] })
        state.gesture = { kind: "resize", page: store.activePage, node, handle, origin: point, abs: absoluteRect(entry.index, node.id) as Rect, dom, guard, flex, next: node }
        return
      }
    }
    const page = pageAt(event.target, point)
    if (page === null) return
    const entry = store.cache.get(page)
    if (tool !== "select" && tool !== "hand") {
      const element = closestData(event.target, "data-node-id")
      let parent: DesignNode | null = null
      if (tool !== "frame" && entry !== undefined && element !== null) {
        let current: DesignNode | undefined = entry.index.byId.get(element.dataset.nodeId ?? "")
        while (current !== undefined && current.kind !== "frame" && current.kind !== "group") current = current.parent === null ? undefined : entry.index.byId.get(current.parent)
        parent = current ?? null
      }
      const parentAbs = parent === null || entry === undefined ? { x: 0, y: 0, width: 0, height: 0 } : (absoluteRect(entry.index, parent.id) as Rect)
      if (tool === "pen") {
        startPen(page, parent, parentAbs, point)
        state.gesture = { kind: "pen" }
        return
      }
      state.gesture = { kind: "create", page, tool, parent, parentAbs, origin: point, current: point }
      return
    }
    const label = closestData(event.target, "data-frame-label")
    const nodeElement = closestData(event.target, "data-node-id")
    const hitId = label?.dataset.frameLabel ?? nodeElement?.dataset.nodeId
    if (entry === undefined || hitId === undefined) {
      state.gesture = { kind: "marquee", page, scope: null, origin: point, additive: event.shiftKey, moved: false }
      return
    }
    const deep = event.metaKey || event.ctrlKey
    const picked = label !== null ? hitId : selectable(entry.index, hitId, deep)
    const node = entry.index.byId.get(picked)
    if (node === undefined) return
    const isTopFrame = node.parent === null && node.kind === "frame" && label === null && hitId === node.id
    if (isTopFrame && !store.selection.includes(node.id)) {
      state.gesture = { kind: "marquee", page, scope: node.id, origin: point, additive: event.shiftKey, moved: false }
      return
    }
    const already = store.selection.includes(picked) && store.activePage === page
    const next = event.shiftKey ? (already ? store.selection.filter((id) => id !== picked) : [...(store.activePage === page ? store.selection : []), picked]) : already ? store.selection : [picked]
    select(next, page)
    if (!event.shiftKey || !already) startMove(page, next, point)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = live.current
    if (event.pointerType === "touch" && state.pointers.has(event.pointerId)) {
      state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (state.pinch !== null && state.pointers.size >= 2) {
        const [a, b] = [...state.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
        const distance = Math.hypot(a.x - b.x, a.y - b.y)
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const box = viewportRef.current?.getBoundingClientRect()
        const previous = state.pinch
        state.camera.push((pending) => {
          const zoomed = zoomAt(pending ?? cameraStore.get(), center.x - (box?.left ?? 0), center.y - (box?.top ?? 0), distance / Math.max(1, previous.distance))
          return { ...zoomed, x: zoomed.x + center.x - previous.center.x, y: zoomed.y + center.y - previous.center.y }
        })
        state.pinch = { distance, center }
        return
      }
    }
    const gesture = state.gesture
    if (gesture === null) {
      if (tool === "pen" && vectorStore.get().pen !== null) movePen(worldPoint(event.clientX, event.clientY), event.altKey)
      return
    }
    if (gesture.kind === "pen") {
      movePen(worldPoint(event.clientX, event.clientY), event.altKey)
      return
    }
    if (gesture.kind === "vector") {
      editPointerMove(worldPoint(event.clientX, event.clientY), event.altKey)
      return
    }
    if (gesture.kind === "pan") {
      const target = { ...gesture.camera, x: gesture.camera.x + event.clientX - gesture.x, y: gesture.camera.y + event.clientY - gesture.y }
      state.camera.push(() => target)
      return
    }
    const point = worldPoint(event.clientX, event.clientY)
    const zoom = cameraStore.get().zoom
    if (gesture.kind === "marquee") {
      gesture.moved ||= Math.hypot(point.x - gesture.origin.x, point.y - gesture.origin.y) * zoom > DRAG_THRESHOLD
      const marquee = rectFromPoints(gesture.origin, point)
      if (gesture.moved) state.paint.push(() => () => {
        setDraft({ marquee })
      })
      return
    }
    if (gesture.kind === "create") {
      gesture.current = point
      const created = rectFromPoints(gesture.origin, point)
      state.paint.push(() => () => {
        setDraft({ create: created })
      })
      return
    }
    if (gesture.kind === "move") {
      const dx = point.x - gesture.origin.x
      const dy = point.y - gesture.origin.y
      if (!gesture.moved && Math.hypot(dx, dy) * zoom < DRAG_THRESHOLD) return
      gesture.moved = true
      const shifted = { ...gesture.union, x: gesture.union.x + dx, y: gesture.union.y + dy }
      const snapped = event.altKey ? { dx: 0, dy: 0, guides: [] } : snap(shifted, gesture.targets, SNAP_PX / zoom)
      const offset = { x: round(dx + snapped.dx), y: round(dy + snapped.dy) }
      gesture.offset = offset
      state.paint.push(() => () => {
        translateAll(gesture.elements, `calc(${String(offset.x)}px * var(--zoom, 1)) calc(${String(offset.y)}px * var(--zoom, 1))`)
        setDraft({ rects: gesture.starts.map((rect) => ({ ...rect, x: rect.x + offset.x, y: rect.y + offset.y })), guides: snapped.guides })
      })
      return
    }
    const local = { x: gesture.node.x, y: gesture.node.y, width: gesture.node.width, height: gesture.node.height }
    const next = resize(local, gesture.handle, point.x - gesture.origin.x, point.y - gesture.origin.y, event.shiftKey)
    const rounded = { x: round(next.x), y: round(next.y), width: round(next.width), height: round(next.height) }
    gesture.next = { ...gesture.node, ...rounded }
    const abs = { x: gesture.abs.x + rounded.x - local.x, y: gesture.abs.y + rounded.y - local.y, width: rounded.width, height: rounded.height }
    state.paint.push(() => () => {
      paintResizeDom(gesture.dom, rounded)
      setDraft({ rects: [abs], size: abs })
    })
  }

  const finish = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = live.current
    if (event.pointerType === "touch") {
      state.pointers.delete(event.pointerId)
      if (state.pointers.size < 2) state.pinch = null
    }
    const gesture = state.gesture
    state.gesture = null
    state.camera.flush()
    state.paint.flush()
    setPanning(state.space)
    if (gesture === null) return
    setDraft(null)
    if (gesture.kind === "pan") return
    if (gesture.kind === "pen") {
      releasePen()
      return
    }
    if (gesture.kind === "vector") {
      editPointerUp()
      return
    }
    if (gesture.kind === "marquee") {
      const entry = designStore.get().cache.get(gesture.page)
      if (entry === undefined) return
      if (!gesture.moved) {
        select(gesture.scope === null ? [] : [gesture.scope], gesture.page)
        return
      }
      const area = rectFromPoints(gesture.origin, worldPoint(event.clientX, event.clientY))
      const hits = childrenOf(entry.index, gesture.scope)
        .filter((node) => node.visible && !node.locked)
        .filter((node) => {
          const rect = absoluteRect(entry.index, node.id) as Rect
          return rect.x < area.x + area.width && area.x < rect.x + rect.width && rect.y < area.y + area.height && area.y < rect.y + rect.height
        })
        .map((node) => node.id)
      const base = gesture.additive && designStore.get().activePage === gesture.page ? designStore.get().selection : []
      select([...new Set([...base, ...hits])], gesture.page)
      return
    }
    if (gesture.kind === "move") {
      translateAll(gesture.elements, "")
      if (!gesture.moved || (gesture.offset.x === 0 && gesture.offset.y === 0)) return
      commit(
        gesture.page,
        gesture.nodes.map((node) => ({ op: "update", id: node.id, set: { x: round(node.x + gesture.offset.x), y: round(node.y + gesture.offset.y) } })),
      )
      return
    }
    if (gesture.kind === "resize") {
      gesture.guard?.disconnect()
      restoreResizeDom(gesture.dom)
      const { x, y, width, height } = gesture.next
      if (x === gesture.node.x && y === gesture.node.y && width === gesture.node.width && height === gesture.node.height) return
      const vector = gesture.node.vector == null ? {} : { vector: scaleVector(gesture.node.vector, width, height) }
      commit(gesture.page, [{ op: "update", id: gesture.node.id, set: gesture.flex ? { width, height, ...vector } : { x, y, width, height, ...vector } }])
      return
    }
    const drawn = rectFromPoints(gesture.origin, gesture.current)
    const breakpoint = designStore.get().project?.settings.breakpoint ?? "desktop"
    const kind = gesture.tool
    const tiny = drawn.width * cameraStore.get().zoom < 4 && drawn.height * cameraStore.get().zoom < 4
    const preset = kind === "frame" ? (breakpointSize(breakpoint) ?? { width: 800, height: 600 }) : DEFAULT_SIZES[kind]
    const size = tiny ? preset : { width: Math.max(1, round(drawn.width)), height: Math.max(1, round(drawn.height)) }
    const rect = { x: round(drawn.x - gesture.parentAbs.x), y: round(drawn.y - gesture.parentAbs.y), ...size }
    const node = newNode(kind, gesture.parent?.id ?? null, rect, kind === "frame" && tiny ? breakpoint : "custom")
    if (commit(gesture.page, [{ op: "insert", node }])) {
      select([node.id], gesture.page)
      setTool("select")
      if (kind === "text") setEditing(node.id)
    }
  }

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (readOnly) return
    if (vectorStore.get().pen !== null) {
      finishPen(false)
      return
    }
    const hit = document.elementFromPoint(event.clientX, event.clientY)
    const element = closestData(hit, "data-node-id")
    const page = pageAt(hit, worldPoint(event.clientX, event.clientY))
    if (element === null || page === null) return
    const entry = designStore.get().cache.get(page)
    const id = element.dataset.nodeId
    if (entry === undefined || id === undefined) return
    const node = entry.index.byId.get(id)
    if (node === undefined) return
    select([id], page)
    if (node.kind === "text" && !node.locked) setEditing(id)
    if (node.kind === "vector" && !node.locked) enterVectorEdit(page, node)
  }

  const activeEntry = activePage === null ? undefined : cache.get(activePage)
  const single = selection.length === 1 && activeEntry !== undefined ? (activeEntry.index.byId.get(selection[0] ?? "") ?? null) : null
  const cursor = panning ? "cursor-grabbing" : tool === "hand" || readOnly ? "cursor-grab" : tool === "select" ? "cursor-default" : "cursor-crosshair"

  return (
    <div
      ref={viewportRef}
      className={cx("relative size-full touch-none overflow-hidden bg-background-tertiary-default outline-none select-none", cursor)}
      data-design-canvas=""
      data-design-theme={theme}
      onDoubleClick={onDoubleClick}
      onPointerCancel={finish}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
    >
      <style>{FX_RULE}</style>
      <div ref={worldRef} className={cx("absolute top-0 left-0 origin-top-left [contain:layout_style]", theme === "dark" && "dark")} data-design-world="">
        <div className="absolute top-0 left-0" data-design-tokens="" style={tokens}>
          {culled.placeholders.map((id) => {
            const summary = byId.get(id)
            return summary === undefined ? null : <Placeholder key={id} entry={cache.get(id)} summary={summary} />
          })}
          {culled.full.map((id) => {
            const summary = byId.get(id)
            const entry = cache.get(id)
            if (summary === undefined) return null
            if (entry === undefined) return <Placeholder key={id} entry={undefined} summary={summary} />
            return <PageLayer key={id} entry={entry} live summary={summary} />
          })}
        </div>
        {readOnly ? null : (
          <>
            <SelectionOverlay draft={draft} entry={activeEntry} layoutKey={tokens} mounted={activePage !== null && culled.full.includes(activePage)} page={activePage} selection={selection} single={single} worldRef={worldRef} />
            <AgentEditOverlay worldRef={worldRef} />
            <Guides draft={draft} />
          </>
        )}
      </div>
      <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" data-design-labels="">
        {culled.placeholders.map((id) => {
          const summary = byId.get(id)
          return summary === undefined ? null : <PlaceholderLabel key={id} summary={summary} />
        })}
        {culled.full.map((id) => {
          const summary = byId.get(id)
          const entry = cache.get(id)
          if (summary === undefined) return null
          if (entry === undefined) return <PlaceholderLabel key={id} summary={summary} />
          return <FrameLabels key={id} entry={entry} selection={id === activePage ? selection : EMPTY} summary={summary} />
        })}
        {readOnly ? null : <VectorOverlay />}
      </div>
    </div>
  )
}

const EMPTY: readonly string[] = []

function translateAll(elements: readonly HTMLElement[], value: string) {
  for (const element of elements) element.style.translate = value
}

function abortGesture(gesture: Gesture | null) {
  if (gesture?.kind === "move") translateAll(gesture.elements, "")
  if (gesture?.kind === "resize") {
    gesture.guard?.disconnect()
    restoreResizeDom(gesture.dom)
  }
}

function nodesAbove(entry: PageEntry, node: DesignNode): string[] {
  const chain: string[] = []
  let current = node.parent
  while (current !== null) {
    chain.push(current)
    current = entry.index.byId.get(current)?.parent ?? null
  }
  return chain
}

export function editableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
}
