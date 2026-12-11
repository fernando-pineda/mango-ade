import { useLayoutEffect, useState, type CSSProperties } from "react"

import { createStore } from "@/lib/store"

import { newNodeId } from "./ids"
import { commit, designStore, select, setTool } from "./store"
import { absoluteRect } from "./tree"
import type { DesignNode, Point, Rect, VectorPath, VectorPoint } from "./types"
import { classify, insertPoint, mapPaths, moveHandle, movePoint, nearestOnPath, normalizePaths, pathToD } from "./vector-math"
import { cameraStore } from "./viewport"

const CLOSE_PX = 9
const SEGMENT_PX = 6

type PenDraft = { page: number; parent: string | null; parentAbs: Rect; points: VectorPoint[]; dragging: number | null; hover: Point | null }
type Target = { path: number; point: number; handle: "inHandle" | "outHandle" | null }
type EditState = { page: number; node: string; source: DesignNode; origin: Point; scale: Point; paths: VectorPath[]; selected: Target | null; drag: (Target & { from: Point; start: VectorPath[] }) | null }
type VectorState = { pen: PenDraft | null; edit: EditState | null }

export const vectorStore = createStore<VectorState>({ pen: null, edit: null })

function patch(change: Partial<VectorState>) {
  vectorStore.set({ ...vectorStore.get(), ...change })
}

function screenDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y) * cameraStore.get().zoom
}

export function nodeWorldRect(page: number, id: string): Rect | null {
  const world = document.querySelector<HTMLElement>("[data-design-world]")
  const element = world?.querySelector<HTMLElement>('[data-page-id="' + String(page) + '"] [data-node-id="' + id + '"]')
  if (world == null || element == null) {
    const entry = designStore.get().cache.get(page)
    return entry === undefined ? null : absoluteRect(entry.index, id)
  }
  const zoom = cameraStore.get().zoom
  const origin = world.getBoundingClientRect()
  const box = element.getBoundingClientRect()
  return { x: (box.left - origin.left) / zoom, y: (box.top - origin.top) / zoom, width: box.width / zoom, height: box.height / zoom }
}

export function startPen(page: number, parent: DesignNode | null, parentAbs: Rect, point: Point) {
  const pen = vectorStore.get().pen
  if (pen !== null && pen.page === page) {
    const first = pen.points[0]
    if (first !== undefined && pen.points.length >= 2 && screenDistance(first, point) <= CLOSE_PX) {
      finishPen(true)
      return
    }
    patch({ pen: { ...pen, points: [...pen.points, { x: point.x, y: point.y, pointType: "corner" }], dragging: pen.points.length } })
    return
  }
  patch({ pen: { page, parent: parent?.id ?? null, parentAbs, points: [{ x: point.x, y: point.y, pointType: "corner" }], dragging: 0, hover: null } })
}

export function movePen(point: Point, alt: boolean) {
  const pen = vectorStore.get().pen
  if (pen === null) return
  if (pen.dragging === null) {
    patch({ pen: { ...pen, hover: point } })
    return
  }
  const index = pen.dragging
  const anchor = pen.points[index] as VectorPoint
  if (screenDistance(anchor, point) < 2) return
  const mirrored = { x: 2 * anchor.x - point.x, y: 2 * anchor.y - point.y }
  const next: VectorPoint = alt ? { ...anchor, outHandle: point, inHandle: anchor.inHandle ?? null, pointType: "corner" } : { ...anchor, outHandle: point, inHandle: mirrored, pointType: "symmetric" }
  patch({ pen: { ...pen, points: pen.points.map((existing, at) => (at === index ? next : existing)), hover: point } })
}

export function releasePen() {
  const pen = vectorStore.get().pen
  if (pen !== null) patch({ pen: { ...pen, dragging: null } })
}

export function cancelPen() {
  patch({ pen: null })
}

export function finishPen(closed = false): boolean {
  const pen = vectorStore.get().pen
  patch({ pen: null })
  if (pen === null) return false
  const points = pen.points.filter((point, at) => at === 0 || screenDistance(point, pen.points[at - 1] as Point) > 0.5 || point.outHandle != null)
  if (points.length < 2) {
    setTool("select")
    return false
  }
  const normalized = normalizePaths([{ id: "p1", closed, points: points.map(classify) }])
  if (normalized === null) return false
  const { bounds, paths } = normalized
  const node: DesignNode = {
    id: newNodeId(),
    parent: pen.parent,
    name: "Vector",
    kind: "vector",
    x: Math.round((bounds.x - pen.parentAbs.x) * 100) / 100,
    y: Math.round((bounds.y - pen.parentAbs.y) * 100) / 100,
    width: Math.round(bounds.width * 100) / 100,
    height: Math.round(bounds.height * 100) / 100,
    visible: true,
    locked: false,
    style: { fill: closed ? "#ffd8bf" : null, stroke: { color: "#111214", width: 2 }, radius: 0, opacity: 1 },
    frame: null,
    layout: null,
    text: null,
    code: null,
    component: null,
    asset: null,
    vector: { viewBox: { width: bounds.width, height: bounds.height }, paths, fillRule: "nonzero", strokeLinecap: "round", strokeLinejoin: "round" },
  }
  const done = commit(pen.page, [{ op: "insert", node }])
  if (done) select([node.id], pen.page)
  setTool("select")
  return done
}

export function enterVectorEdit(page: number, node: DesignNode, selected: Target | null = null) {
  const vector = node.vector
  const rect = nodeWorldRect(page, node.id)
  if (vector == null || rect === null) return
  const kept = selected !== null && vector.paths[selected.path]?.points[selected.point] !== undefined ? selected : null
  patch({ edit: { page, node: node.id, source: node, origin: { x: rect.x, y: rect.y }, scale: { x: rect.width / Math.max(1e-6, vector.viewBox.width), y: rect.height / Math.max(1e-6, vector.viewBox.height) }, paths: vector.paths, selected: kept, drag: null } })
}

export function exitVectorEdit() {
  if (vectorStore.get().edit !== null) patch({ edit: null })
}

function toWorld(edit: EditState, point: Point): Point {
  return { x: edit.origin.x + point.x * edit.scale.x, y: edit.origin.y + point.y * edit.scale.y }
}

function toLocal(edit: EditState, point: Point): Point {
  return { x: (point.x - edit.origin.x) / edit.scale.x, y: (point.y - edit.origin.y) / edit.scale.y }
}

function editedNode(edit: EditState): DesignNode | undefined {
  return designStore.get().cache.get(edit.page)?.index.byId.get(edit.node)
}

function commitPaths(edit: EditState, paths: VectorPath[]) {
  const node = editedNode(edit)
  const vector = node?.vector
  if (node === undefined || vector == null) return
  const normalized = normalizePaths(paths)
  if (normalized === null) return
  const { bounds } = normalized
  const set = {
    x: Math.round((node.x + bounds.x * edit.scale.x) * 100) / 100,
    y: Math.round((node.y + bounds.y * edit.scale.y) * 100) / 100,
    width: Math.round(bounds.width * edit.scale.x * 100) / 100,
    height: Math.round(bounds.height * edit.scale.y * 100) / 100,
    vector: { viewBox: { width: bounds.width, height: bounds.height }, paths: normalized.paths },
  }
  if (commit(edit.page, [{ op: "update", id: node.id, set }])) {
    const origin = toWorld(edit, { x: bounds.x, y: bounds.y })
    patch({ edit: { ...edit, source: editedNode(edit) ?? node, origin, paths: normalized.paths, drag: null } })
  }
}

function parseTarget(element: Element | null): Target | null {
  const raw = element?.closest<HTMLElement>("[data-vector-target]")?.dataset.vectorTarget
  if (raw === undefined) return null
  const [path, point, handle] = raw.split(":")
  return { path: Number(path), point: Number(point), handle: handle === "in" ? "inHandle" : handle === "out" ? "outHandle" : null }
}

export function editPointerDown(target: EventTarget | null, point: Point): boolean {
  const edit = vectorStore.get().edit
  if (edit === null) return false
  const hit = parseTarget(target instanceof Element ? target : null)
  if (hit !== null) {
    patch({ edit: { ...edit, selected: { ...hit, handle: null }, drag: { ...hit, from: point, start: edit.paths } } })
    return true
  }
  const local = toLocal(edit, point)
  let best: { path: number; segment: number; t: number; distance: number } | null = null
  edit.paths.forEach((path, index) => {
    const found = nearestOnPath(path, point, (p) => toWorld(edit, p))
    if (found !== null && (best === null || found.distance < best.distance)) best = { ...found, path: index }
  })
  const near = best as { path: number; segment: number; t: number; distance: number } | null
  if (near !== null && near.distance * cameraStore.get().zoom <= SEGMENT_PX) {
    const paths = edit.paths.map((path, index) => (index === near.path ? insertPoint(path, near.segment, near.t) : path))
    const selected = { path: near.path, point: near.segment + 1, handle: null }
    patch({ edit: { ...edit, paths, selected } })
    commitPaths({ ...edit, paths, selected }, paths)
    return true
  }
  const node = editedNode(edit)
  const inside = node !== undefined && local.x >= 0 && local.y >= 0 && local.x * edit.scale.x <= node.width && local.y * edit.scale.y <= node.height
  if (!inside) exitVectorEdit()
  else patch({ edit: { ...edit, selected: null } })
  return inside
}

export function editPointerMove(point: Point, alt: boolean): boolean {
  const edit = vectorStore.get().edit
  const drag = edit?.drag
  if (edit == null || drag == null) return false
  const from = toLocal(edit, drag.from)
  const to = toLocal(edit, point)
  const paths = drag.start.map((path, index) => {
    if (index !== drag.path) return path
    return {
      ...path,
      points: path.points.map((current, at) => {
        if (at !== drag.point) return current
        if (drag.handle === null) return movePoint(current, to.x - from.x, to.y - from.y)
        return moveHandle(current, drag.handle, to, alt)
      }),
    }
  })
  patch({ edit: { ...edit, paths } })
  return true
}

export function editPointerUp(): boolean {
  const edit = vectorStore.get().edit
  if (edit?.drag == null) return false
  if (edit.paths === edit.drag.start) patch({ edit: { ...edit, drag: null } })
  else commitPaths(edit, edit.paths)
  return true
}

export function updateSelectedPoint(change: (point: VectorPoint, prev: Point | null, next: Point | null) => VectorPoint) {
  const edit = vectorStore.get().edit
  const selected = edit?.selected
  if (edit == null || selected == null) return
  const paths = edit.paths.map((path, index) => {
    if (index !== selected.path) return path
    const count = path.points.length
    return {
      ...path,
      points: path.points.map((point, at) => {
        if (at !== selected.point) return point
        const prev = at > 0 || path.closed ? (path.points[(at - 1 + count) % count] ?? null) : null
        const next = at < count - 1 || path.closed ? (path.points[(at + 1) % count] ?? null) : null
        return change(point, prev, next)
      }),
    }
  })
  commitPaths(edit, paths)
}

export function toggleClosed(path: number) {
  const edit = vectorStore.get().edit
  if (edit === null) return
  commitPaths(edit, edit.paths.map((candidate, index) => (index === path ? { ...candidate, closed: !candidate.closed } : candidate)))
}

export function deleteSelectedPoint(): boolean {
  const edit = vectorStore.get().edit
  const selected = edit?.selected
  if (edit == null || selected == null) return false
  const paths = edit.paths
    .map((path, index) => (index === selected.path ? { ...path, points: path.points.filter((_, at) => at !== selected.point) } : path))
    .filter((path) => path.points.length >= 2)
  if (paths.length === 0) return true
  patch({ edit: { ...edit, selected: null } })
  commitPaths({ ...edit, selected: null }, paths)
  return true
}

export function vectorKey(event: KeyboardEvent): boolean {
  const { pen, edit } = vectorStore.get()
  const key = event.key.toLowerCase()
  if (pen !== null && (key === "enter" || key === "escape")) {
    finishPen(false)
    return true
  }
  if (pen !== null && (key === "backspace" || key === "delete")) {
    const points = pen.points.slice(0, -1)
    patch({ pen: points.length === 0 ? null : { ...pen, points, dragging: null } })
    return true
  }
  if (edit === null) return false
  if (key === "enter" || key === "escape") {
    exitVectorEdit()
    return true
  }
  if (key === "backspace" || key === "delete") return deleteSelectedPoint()
  return false
}

function at(point: Point): CSSProperties {
  return { transform: "translate3d(calc(" + String(point.x) + "px * var(--zoom) + var(--cam-x)), calc(" + String(point.y) + "px * var(--zoom) + var(--cam-y)), 0) translate(-50%, -50%)" }
}

function line(from: Point, to: Point): CSSProperties {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  return {
    width: "calc(" + String(Math.hypot(to.x - from.x, to.y - from.y)) + "px * var(--zoom))",
    transform: "translate3d(calc(" + String(from.x) + "px * var(--zoom) + var(--cam-x)), calc(" + String(from.y) + "px * var(--zoom) + var(--cam-y)), 0) rotate(" + String(angle) + "rad)",
    transformOrigin: "0 50%",
  }
}

const WORLD_SVG: CSSProperties = { transform: "translate(var(--cam-x), var(--cam-y)) scale(var(--zoom))", transformOrigin: "0 0" }

function Handles({ anchor, target, selected }: { anchor: VectorPoint; target: string; selected: boolean }) {
  return (
    <>
      {(["inHandle", "outHandle"] as const).map((which) => {
        const handle = anchor[which]
        if (handle == null || (Math.abs(handle.x - anchor.x) < 1e-6 && Math.abs(handle.y - anchor.y) < 1e-6)) return null
        return (
          <span key={which}>
            <span className="absolute top-0 left-0 h-px bg-accent-500" style={line(anchor, handle)} />
            <span className={"pointer-events-auto absolute top-0 left-0 size-2.5 cursor-move rounded-full border border-accent-500 " + (selected ? "bg-accent-500" : "bg-white")} data-vector-target={target + ":" + (which === "inHandle" ? "in" : "out")} style={at(handle)} />
          </span>
        )
      })}
    </>
  )
}

export function VectorOverlay() {
  const { pen, edit } = vectorStore.use((state) => state)
  const [, setTick] = useState(0)
  useLayoutEffect(() => {
    if (edit === null) return
    const node = editedNode(edit)
    if (node?.vector == null) exitVectorEdit()
    return designStore.subscribe(() => {
      setTick((tick) => tick + 1)
    })
  }, [edit])
  useLayoutEffect(() => {
    if (edit === null || edit.drag !== null) return
    const node = editedNode(edit)
    if (node === undefined || node === edit.source) return
    if (node.vector == null) exitVectorEdit()
    else enterVectorEdit(edit.page, node, edit.selected)
  })
  if (pen === null && edit === null) return null
  if (pen !== null) {
    const last = pen.points[pen.points.length - 1]
    const d = pathToD({ id: "draft", closed: false, points: pen.points })
    return (
      <div className="pointer-events-none absolute inset-0" data-pen-overlay="">
        <svg className="absolute top-0 left-0 overflow-visible" height="1" style={WORLD_SVG} width="1">
          <path d={d} fill="none" stroke="var(--color-accent-500)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          {last !== undefined && pen.hover !== null && pen.dragging === null ? <line stroke="var(--color-accent-500)" strokeDasharray="4 4" strokeWidth={1} vectorEffect="non-scaling-stroke" x1={last.outHandle?.x ?? last.x} x2={pen.hover.x} y1={last.outHandle?.y ?? last.y} y2={pen.hover.y} /> : null}
        </svg>
        {pen.points.map((point, index) => (
          <span key={index}>
            <Handles anchor={point} selected={false} target={"pen:" + String(index)} />
            <span className={"absolute top-0 left-0 size-2.5 rounded-[2px] border border-accent-500 " + (index === 0 && pen.points.length > 1 ? "bg-accent-500" : "bg-white")} data-pen-anchor={index} style={at(point)} />
          </span>
        ))}
      </div>
    )
  }
  if (edit === null) return null
  const worldPaths = mapPaths(edit.paths, (point) => toWorld(edit, point))
  return (
    <div className="pointer-events-none absolute inset-0" data-vector-editor={edit.node}>
      <svg className="absolute top-0 left-0 overflow-visible" height="1" style={WORLD_SVG} width="1">
        {worldPaths.map((path) => (
          <path key={path.id} d={pathToD(path)} fill="none" stroke="var(--color-accent-500)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {worldPaths.map((path, pathIndex) =>
        path.points.map((point, pointIndex) => {
          const target = String(pathIndex) + ":" + String(pointIndex)
          const selected = edit.selected?.path === pathIndex && edit.selected.point === pointIndex
          return (
            <span key={path.id + ":" + String(pointIndex)}>
              {selected || edit.paths[pathIndex]?.points.length === 2 || (edit.selected?.path === pathIndex && Math.abs(edit.selected.point - pointIndex) <= 1) ? <Handles anchor={point} selected={selected} target={target} /> : null}
              <span
                className={"pointer-events-auto absolute top-0 left-0 size-2.5 cursor-move border border-accent-500 " + (point.pointType === "corner" ? "rounded-[2px] " : "rounded-full ") + (selected ? "bg-accent-500" : "bg-white")}
                data-vector-anchor={target}
                data-vector-target={target}
                style={at(point)}
              />
            </span>
          )
        }),
      )}
    </div>
  )
}
