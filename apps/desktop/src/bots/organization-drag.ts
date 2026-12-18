import { createContext, useCallback, useLayoutEffect, useMemo, useRef } from "react"

import { createStore } from "@/lib/store"
import {
  PINNED,
  ROOT,
  sidebarRowKey,
  sidebarRows,
  type BotEntry,
  type FolderEntry,
  type GroupEntry,
  type Organized,
  type SidebarLayout,
  type SidebarRow,
} from "@/sidebar/rows"
import type { SessionEntry, SessionKey } from "@/state/places"
import { expandRow, setSidebarLayout, workspaceStore } from "@/state/workspace"

import { moveItem } from "./organization"

const MOUSE_THRESHOLD_PX = 5
const TOUCH_SLOP_PX = 8
const LONG_PRESS_MS = 250
const DWELL_MS = 450
const EDGE_PX = 40
const EDGE_SPEED_PX = 14
const SIDE_SLACK_PX = 32
const DRAGGING_BODY = ["select-none", "cursor-grabbing"]
const CLICK_GRACE_MS = 350

export const FOLDERS = "folders"

export const ROW_SPRING = { type: "spring", stiffness: 640, damping: 46, mass: 0.6 } as const

export type DragItem =
  | { kind: "bot"; rowKey: string; container: string; entry: BotEntry }
  | { kind: "group"; rowKey: string; container: string; entry: GroupEntry }
  | { kind: "folder"; rowKey: string; container: typeof FOLDERS; entry: FolderEntry }

export type DropTarget = { container: string; before: string | null; into?: boolean }

export type RowMetrics = { heightOf: (row: SidebarRow) => number; gap: number }

export type Grab = { offsetX: number; offsetY: number; width: number; height: number }

export type SidebarDrag = { item: DragItem; target: DropTarget | null; grab: Grab }

export type DragSurface = {
  content: HTMLElement
  scroller: HTMLElement
  metrics: RowMetrics
  baseRows: (item: DragItem) => SidebarRow[]
  previewRows: (item: DragItem, target: DropTarget | null) => SidebarRow[]
}

export const sidebarDragStore = createStore<SidebarDrag | null>(null)

export const dragPointerStore = createStore<{ x: number; y: number }>({ x: 0, y: 0 })

export const pendingPlacementStore = createStore<ReadonlyMap<string, string | null>>(new Map())

export const organizationErrorStore = createStore<string | null>(null)

export const DragSurfaceContext = createContext<() => DragSurface | null>(() => null)

export function dragItemOf(row: SidebarRow): DragItem | null {
  if (row.kind === "bot") return { kind: "bot", rowKey: row.rowKey, container: row.container, entry: row.entry }
  if (row.kind === "group") return { kind: "group", rowKey: row.rowKey, container: row.container, entry: row.entry }
  if (row.kind === "folder") return { kind: "folder", rowKey: row.rowKey, container: FOLDERS, entry: row.entry }
  return null
}

export function rowOffsets(rows: readonly SidebarRow[], metrics: RowMetrics): number[] {
  let top = 0
  return rows.map((row) => {
    const start = top
    top += metrics.heightOf(row) + metrics.gap
    return start
  })
}

function isItem(row: SidebarRow): row is Extract<SidebarRow, { kind: "bot" | "group" }> {
  return row.kind === "bot" || row.kind === "group"
}

function nextSibling(rows: readonly SidebarRow[], index: number, container: string): string | null {
  for (const row of rows.slice(index + 1)) {
    if (container === FOLDERS) {
      if (row.kind === "folder") return row.rowKey
      continue
    }
    if (isItem(row) && row.container === container) return row.rowKey
    if (row.kind === "folder" || row.kind === "section") return null
  }
  return null
}

function ownerOf(rows: readonly SidebarRow[], index: number): number {
  for (let at = index; at >= 0; at -= 1) {
    const row = rows[at]
    if (row !== undefined && (row.kind !== "session" || row.depth === 0)) return at
  }
  return -1
}

function folderTarget(rows: readonly SidebarRow[], index: number, lower: boolean): DropTarget {
  const firstFolder = rows.findIndex((row) => row.kind === "folder")
  if (firstFolder < 0) return { container: FOLDERS, before: null }
  if (index < firstFolder) return { container: FOLDERS, before: sidebarRowKey(rows[firstFolder] as SidebarRow) }
  const row = rows[rows[index]?.kind === "session" ? ownerOf(rows, index) : index]
  if (row?.kind === "folder") return { container: FOLDERS, before: lower ? nextSibling(rows, index, FOLDERS) : row.rowKey }
  if (row !== undefined && isItem(row) && row.container !== ROOT && row.container !== PINNED) {
    const owner = rows.findIndex((candidate) => candidate.kind === "folder" && candidate.rowKey === row.container)
    return { container: FOLDERS, before: nextSibling(rows, owner, FOLDERS) }
  }
  return { container: FOLDERS, before: null }
}

export function resolveDrop(rows: readonly SidebarRow[], item: DragItem, y: number, metrics: RowMetrics): DropTarget | null {
  const offsets = rowOffsets(rows, metrics)
  let index = rows.findIndex((row, at) => y < (offsets[at] ?? 0) + metrics.heightOf(row) + metrics.gap / 2)
  if (index < 0) index = rows.length
  const row = rows[index]
  const lower = row !== undefined && y >= (offsets[index] ?? 0) + metrics.heightOf(row) / 2
  if (item.kind === "folder") return folderTarget(rows, index, lower)
  if (row === undefined) return { container: ROOT, before: null }
  if (row.kind === "section") {
    const first = rows[index + 1]
    return item.kind === "bot" && first !== undefined && isItem(first) && first.container === PINNED ? { container: PINNED, before: first.rowKey } : null
  }
  if (row.kind === "folder") return { container: row.rowKey, before: null, into: true }
  const at = row.kind === "session" ? ownerOf(rows, index) : index
  const owner = rows[at]
  if (owner === undefined || owner.kind === "section") return null
  if (owner.kind === "folder") return { container: owner.rowKey, before: null, into: true }
  if (owner.kind === "session") {
    if (!owner.pinned) return { container: ROOT, before: null }
    return item.kind === "bot" ? { container: PINNED, before: null } : null
  }
  if (owner.container === PINNED && item.kind !== "bot") return null
  const before = row.kind === "session" || lower ? nextSibling(rows, at, owner.container) : owner.rowKey
  return { container: owner.container, before }
}

export function locateDrop(preview: readonly SidebarRow[], item: DragItem, current: DropTarget | null, y: number, metrics: RowMetrics): DropTarget | null {
  const base = preview.filter((row) => sidebarRowKey(row) !== item.rowKey)
  const slot = preview.findIndex((row) => sidebarRowKey(row) === item.rowKey)
  if (slot < 0) return resolveDrop(base, item, y, metrics)
  const row = preview[slot] as SidebarRow
  const top = rowOffsets(preview, metrics)[slot] ?? 0
  const size = metrics.heightOf(row) + metrics.gap
  if (y >= top && y < top + size) return current
  return resolveDrop(base, item, y >= top + size ? y - size : y, metrics)
}

export type Arranged = { order: string[]; pinnedBots: string[]; placement: string | null | undefined }

export function arrange(rows: readonly SidebarRow[], item: DragItem, target: DropTarget, order: readonly string[], pinnedBots: readonly string[]): Arranged {
  const siblings = rows.flatMap((row) => {
    if (target.container === FOLDERS) return row.kind === "folder" ? [row.rowKey] : []
    return isItem(row) && row.container === target.container ? [row.rowKey] : []
  })
  const at = target.before === null ? -1 : siblings.indexOf(target.before)
  const sequence = at < 0 ? [...siblings, item.rowKey] : [...siblings.slice(0, at), item.rowKey, ...siblings.slice(at)]
  if (target.container === PINNED) {
    const pinned = sequence.map((key) => key.slice("bot:".length))
    return { order: [...order], pinnedBots: [...pinned, ...pinnedBots.filter((key) => !pinned.includes(key))], placement: undefined }
  }
  const moved = new Set(sequence)
  return {
    order: [...order.filter((key) => !moved.has(key)), ...sequence],
    pinnedBots: item.kind === "bot" ? pinnedBots.filter((key) => key !== item.entry.key) : [...pinnedBots],
    placement: item.kind === "folder" ? undefined : target.container === ROOT ? null : target.container,
  }
}

function sameTarget(a: DropTarget | null, b: DropTarget | null): boolean {
  return a?.container === b?.container && a?.before === b?.before && a?.into === b?.into
}

export type RowInputs = {
  sessions: Iterable<SessionEntry>
  pinned: ReadonlySet<SessionKey>
  collapsed: ReadonlySet<string>
  bots: readonly BotEntry[]
  pinnedBots: readonly string[]
  organized: Organized
}

function rowsFor(inputs: RowInputs, layout: SidebarLayout, item: DragItem | null, pinnedBots = inputs.pinnedBots): SidebarRow[] {
  const collapsed = item === null ? inputs.collapsed : new Set(inputs.collapsed).add(item.rowKey)
  return sidebarRows(inputs.sessions, inputs.pinned, collapsed, inputs.bots, pinnedBots, inputs.organized, layout)
}

function withPlacement(pending: ReadonlyMap<string, string | null>, key: string, placement: string | null | undefined): ReadonlyMap<string, string | null> {
  return placement === undefined ? pending : new Map(pending).set(key, placement)
}

type Saved = { order: readonly string[]; pending: ReadonlyMap<string, string | null> }

function baseOf(inputs: RowInputs, saved: Saved, item: DragItem): SidebarRow[] {
  return rowsFor(inputs, { order: saved.order, placement: saved.pending }, item).filter((row) => sidebarRowKey(row) !== item.rowKey)
}

function previewOf(inputs: RowInputs, saved: Saved, item: DragItem, target: DropTarget | null): SidebarRow[] {
  const layout = { order: saved.order, placement: saved.pending }
  if (target === null) return rowsFor(inputs, layout, item)
  const next = arrange(baseOf(inputs, saved, item), item, target, saved.order, inputs.pinnedBots)
  return rowsFor(inputs, { order: next.order, placement: withPlacement(saved.pending, item.rowKey, next.placement) }, item, next.pinnedBots)
}

export function useArrangedRows(inputs: RowInputs): Pick<DragSurface, "baseRows" | "previewRows"> & { rows: SidebarRow[] } {
  const order = workspaceStore.use((workspace) => workspace.sidebarOrder)
  const pending = pendingPlacementStore.use((current) => current)
  const drag = sidebarDragStore.use((current) => current)
  const { sessions, pinned, collapsed, bots, pinnedBots, organized } = inputs
  const rows = useMemo(() => {
    const current = { sessions, pinned, collapsed, bots, pinnedBots, organized }
    const saved = { order, pending }
    return drag === null ? rowsFor(current, { order, placement: pending }, null) : previewOf(current, saved, drag.item, drag.target)
  }, [sessions, pinned, collapsed, bots, pinnedBots, organized, order, pending, drag])
  const latest = useRef({ inputs, saved: { order, pending } })
  useLayoutEffect(() => {
    latest.current = { inputs, saved: { order, pending } }
  })
  const baseRows = useCallback((item: DragItem) => baseOf(latest.current.inputs, latest.current.saved, item), [])
  const previewRows = useCallback((item: DragItem, target: DropTarget | null) => previewOf(latest.current.inputs, latest.current.saved, item, target), [])
  return { rows, baseRows, previewRows }
}

export function useDragged(rowKey: string): boolean {
  return sidebarDragStore.use((drag) => drag?.item.rowKey === rowKey)
}

export function useFolderDropActive(rowKey: string): boolean {
  return sidebarDragStore.use((drag) => drag?.target?.into === true && drag.target.container === rowKey)
}

function folderName(rows: readonly SidebarRow[], key: string): string | null {
  const row = rows.find((candidate) => candidate.kind === "folder" && candidate.rowKey === key)
  return row?.kind === "folder" ? row.entry.name : null
}

const moves = new Map<string, { token: number; done: Promise<void> }>()
let nextMove = 0

function settle(key: string, token: number) {
  if (moves.get(key)?.token !== token) return
  moves.delete(key)
  const next = new Map(pendingPlacementStore.get())
  next.delete(key)
  pendingPlacementStore.set(next)
}

export function restoreKey(current: readonly string[], before: readonly string[], key: string): string[] {
  const without = current.filter((known) => known !== key)
  const at = before.indexOf(key)
  if (at < 0) return without
  const anchor = before.slice(at + 1).find((known) => without.includes(known))
  if (anchor === undefined) return [...without, key]
  const index = without.indexOf(anchor)
  return [...without.slice(0, index), key, ...without.slice(index)]
}

export function commitDrop(rows: readonly SidebarRow[], item: DragItem, target: DropTarget): Promise<void> {
  const before = workspaceStore.get()
  const next = arrange(rows, item, target, before.sidebarOrder, before.pinnedBots)
  setSidebarLayout(next.order, next.pinnedBots)
  if (item.kind === "folder" || next.placement === undefined) return Promise.resolve()
  const name = next.placement === null ? null : folderName(rows, next.placement)
  const id = item.kind === "bot" ? item.entry.listed.bot.id : item.entry.listed.group.id
  const folder = item.kind === "bot" ? (item.entry.listed.folder ?? null) : item.entry.listed.group.folder
  const moveTarget = { kind: item.kind, id, name: dragName(item), folder }
  const wasPinned = item.kind === "bot" && before.pinnedBots.includes(item.entry.key)
  const token = (nextMove += 1)
  pendingPlacementStore.set(new Map(pendingPlacementStore.get()).set(item.rowKey, next.placement))
  const done = (moves.get(item.rowKey)?.done ?? Promise.resolve())
    .then(() => moveItem(item.entry.place, moveTarget, name))
    .then(() => {
      organizationErrorStore.set(null)
    })
    .catch((failure: unknown) => {
      const now = workspaceStore.get()
      const pinnedBots = wasPinned && !now.pinnedBots.includes(item.entry.key) ? restoreKey(now.pinnedBots, before.pinnedBots, item.entry.key) : now.pinnedBots
      setSidebarLayout(restoreKey(now.sidebarOrder, before.sidebarOrder, item.rowKey), pinnedBots)
      organizationErrorStore.set(`Could not move ${dragName(item)}: ${String(failure)}`)
    })
    .finally(() => {
      settle(item.rowKey, token)
    })
  moves.set(item.rowKey, { token, done })
  return done
}

export function dragName(item: DragItem): string {
  if (item.kind === "bot") return item.entry.listed.bot.spec.name
  if (item.kind === "group") return item.entry.listed.group.spec.name
  return item.entry.name
}

function swallowNextClick(released: boolean) {
  const swallow = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
  }
  const expire = () => {
    setTimeout(() => {
      window.removeEventListener("click", swallow, { capture: true })
    }, CLICK_GRACE_MS)
  }
  window.addEventListener("click", swallow, { capture: true, once: true })
  if (released) expire()
  else window.addEventListener("pointerup", expire, { capture: true, once: true })
}

export function startSidebarDrag(event: React.PointerEvent<HTMLElement>, item: DragItem, surface: DragSurface | null) {
  if (surface === null || event.button !== 0 || !event.isPrimary) return
  if (event.target instanceof Element && event.target.closest("[data-no-drag]") !== null) return
  const source = event.currentTarget
  const touch = event.pointerType === "touch"
  const pointerId = event.pointerId
  const rect = source.getBoundingClientRect()
  const startX = event.clientX
  const startY = event.clientY
  const grab = { offsetX: startX - rect.left, offsetY: startY - rect.top, width: rect.width, height: rect.height }
  const { scroller } = surface
  let dragging = false
  let dirty = false
  let pointer = { x: startX, y: startY }
  let target: DropTarget | null = null
  let press: ReturnType<typeof setTimeout> | undefined
  let dwell: ReturnType<typeof setTimeout> | undefined
  let frame = 0

  const locate = (): DropTarget | null => {
    const bounds = scroller.getBoundingClientRect()
    if (pointer.x < bounds.left - SIDE_SLACK_PX || pointer.x > bounds.right + SIDE_SLACK_PX) return null
    const y = pointer.y - surface.content.getBoundingClientRect().top
    return locateDrop(surface.previewRows(item, target), item, target, y, surface.metrics)
  }
  const show = (next: DropTarget | null) => {
    target = next
    sidebarDragStore.set({ item, target, grab })
    clearTimeout(dwell)
    const folder = next?.into === true ? next.container : null
    if (folder !== null && workspaceStore.get().collapsed.includes(folder)) {
      dwell = setTimeout(() => {
        expandRow(folder)
      }, DWELL_MS)
    }
  }
  const retarget = () => {
    dirty = false
    const next = locate()
    if (!sameTarget(next, target)) show(next)
  }
  const tick = () => {
    const bounds = scroller.getBoundingClientRect()
    const upward = Math.min(1, Math.max(0, (bounds.top + EDGE_PX - pointer.y) / EDGE_PX))
    const downward = Math.min(1, Math.max(0, (pointer.y - (bounds.bottom - EDGE_PX)) / EDGE_PX))
    const delta = Math.round((downward - upward) * EDGE_SPEED_PX)
    if (delta !== 0) {
      const before = scroller.scrollTop
      scroller.scrollTop = before + delta
      if (scroller.scrollTop !== before) dirty = true
    }
    if (dirty) retarget()
    frame = requestAnimationFrame(tick)
  }
  const begin = () => {
    dragging = true
    organizationErrorStore.set(null)
    document.body.classList.add(...DRAGGING_BODY)
    window.getSelection()?.removeAllRanges()
    if (scroller.isConnected) scroller.setPointerCapture(pointerId)
    if (touch && "vibrate" in navigator) navigator.vibrate(8)
    dragPointerStore.set(pointer)
    show(locate())
    frame = requestAnimationFrame(tick)
  }
  const finish = (drop: boolean, released: boolean) => {
    clearTimeout(press)
    clearTimeout(dwell)
    cancelAnimationFrame(frame)
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", up)
    window.removeEventListener("pointercancel", cancel)
    window.removeEventListener("keydown", key, { capture: true })
    window.removeEventListener("touchmove", blockTouch, { capture: true })
    source.removeEventListener("touchmove", blockTouch)
    window.removeEventListener("contextmenu", blockMenu, { capture: true })
    if (!dragging) return
    if (scroller.hasPointerCapture(pointerId)) scroller.releasePointerCapture(pointerId)
    document.body.classList.remove(...DRAGGING_BODY)
    swallowNextClick(released)
    const rows = surface.baseRows(item)
    sidebarDragStore.set(null)
    if (drop && target !== null) void commitDrop(rows, item, target)
  }
  const move = (moved: PointerEvent) => {
    if (moved.pointerId !== pointerId) return
    pointer = { x: moved.clientX, y: moved.clientY }
    if (dragging) {
      dragPointerStore.set(pointer)
      dirty = true
      return
    }
    const distance = Math.hypot(pointer.x - startX, pointer.y - startY)
    if (touch) {
      if (distance > TOUCH_SLOP_PX) finish(false, true)
      return
    }
    if (distance >= MOUSE_THRESHOLD_PX) begin()
  }
  const up = (released: PointerEvent) => {
    if (released.pointerId !== pointerId) return
    pointer = { x: released.clientX, y: released.clientY }
    if (dragging) retarget()
    finish(true, true)
  }
  const cancel = (cancelled: PointerEvent) => {
    if (cancelled.pointerId === pointerId) finish(false, true)
  }
  const key = (pressed: KeyboardEvent) => {
    if (pressed.key !== "Escape" || !dragging) return
    pressed.preventDefault()
    pressed.stopPropagation()
    finish(false, false)
  }
  const blockTouch = (moved: TouchEvent) => {
    if (!dragging) return
    moved.preventDefault()
    moved.stopPropagation()
  }
  const blockMenu = (opened: Event) => {
    if (dragging) opened.preventDefault()
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", up)
  window.addEventListener("pointercancel", cancel)
  window.addEventListener("keydown", key, { capture: true })
  window.addEventListener("touchmove", blockTouch, { capture: true, passive: false })
  source.addEventListener("touchmove", blockTouch, { passive: false })
  window.addEventListener("contextmenu", blockMenu, { capture: true })
  if (touch) press = setTimeout(begin, LONG_PRESS_MS)
}
