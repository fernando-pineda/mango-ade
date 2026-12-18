import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { moveToFolder, type MoveTarget } from "./organization"

const DRAG_THRESHOLD_PX = 4

export type DragSource = { place: PlaceId; key: string; target: MoveTarget }

export type DropTarget = { kind: "folder"; folder: number } | { kind: "root" }

export type OrganizationDrag = { source: DragSource; x: number; y: number; over: DropTarget | null }

export const organizationDragStore = createStore<OrganizationDrag | null>(null)

export const organizationErrorStore = createStore<string | null>(null)

export function dropTargetAt(element: Element | null, source: DragSource): DropTarget | null {
  const folder = element?.closest<HTMLElement>("[data-drop-folder]")
  if (folder) {
    const id = Number(folder.dataset.dropFolder)
    if (folder.dataset.dropPlace !== source.place || id === source.target.folder) return null
    return { kind: "folder", folder: id }
  }
  if (element?.closest("[data-drop-root]") && source.target.folder !== null) return { kind: "root" }
  return null
}

export function useFolderDropActive(place: PlaceId, folder: number): boolean {
  return organizationDragStore.use((drag) => drag?.source.place === place && drag.over?.kind === "folder" && drag.over.folder === folder)
}

export function useRootDropActive(): boolean {
  return organizationDragStore.use((drag) => drag?.over?.kind === "root")
}

export function useDragged(key: string): boolean {
  return organizationDragStore.use((drag) => drag?.source.key === key)
}

function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
  }
  window.addEventListener("click", swallow, { capture: true, once: true })
  setTimeout(() => {
    window.removeEventListener("click", swallow, { capture: true })
  }, 0)
}

export function startOrganizationDrag(event: React.PointerEvent, source: DragSource) {
  if (event.button !== 0) return
  const startX = event.clientX
  const startY = event.clientY
  let dragging = false
  const overAt = (x: number, y: number) => dropTargetAt(document.elementFromPoint(x, y), source)
  const move = (moved: PointerEvent) => {
    if (!dragging && Math.hypot(moved.clientX - startX, moved.clientY - startY) < DRAG_THRESHOLD_PX) return
    if (!dragging) organizationErrorStore.set(null)
    dragging = true
    organizationDragStore.set({ source, x: moved.clientX, y: moved.clientY, over: overAt(moved.clientX, moved.clientY) })
  }
  const up = (released: PointerEvent) => {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", up)
    window.removeEventListener("pointercancel", up)
    organizationDragStore.set(null)
    if (!dragging) return
    swallowNextClick()
    const over = released.type === "pointerup" ? overAt(released.clientX, released.clientY) : null
    if (over === null) return
    moveToFolder(source.place, source.target, over.kind === "folder" ? over.folder : null).catch((failure: unknown) => {
      organizationErrorStore.set(`Could not move ${source.target.name}: ${String(failure)}`)
    })
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", up)
  window.addEventListener("pointercancel", up)
}
