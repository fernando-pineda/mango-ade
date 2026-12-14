import { breakpointSize } from "./presets"
import { addPage, commit, designStore, ensurePages, remapIds, select, type PageEntry } from "./store"
import { newNodeId } from "./ids"
import { cameraStore, viewportSize } from "./viewport"
import { toWorld } from "./camera"
import { contains } from "./spatial"
import { absoluteRect, ancestors, childrenOf, inAutoLayout } from "./tree"
import type { Asset, Breakpoint, DesignNode, LibraryItem, NodeOp } from "./types"

let clipboard: DesignNode[] = []

export function activeEntry(): { page: number; entry: PageEntry } | null {
  const { activePage, cache } = designStore.get()
  if (activePage === null) return null
  const entry = cache.get(activePage)
  return entry === undefined ? null : { page: activePage, entry }
}

export function topSelection(entry: PageEntry, selection: readonly string[]): DesignNode[] {
  const chosen = new Set(selection)
  return selection
    .map((id) => entry.index.byId.get(id))
    .filter((node): node is DesignNode => node !== undefined && !ancestors(entry.index, node.id).some((parent) => chosen.has(parent.id)))
}

export function deleteSelection() {
  const active = activeEntry()
  if (active === null) return
  const doomed = topSelection(active.entry, designStore.get().selection).filter((node) => !node.locked)
  if (doomed.length === 0) return
  commit(
    active.page,
    doomed.map((node) => ({ op: "delete", id: node.id })),
  )
}

function subtree(entry: PageEntry, roots: readonly DesignNode[]): DesignNode[] {
  const wanted = new Set<string>()
  const visit = (node: DesignNode) => {
    wanted.add(node.id)
    for (const child of childrenOf(entry.index, node.id)) visit(child)
  }
  for (const root of roots) visit(root)
  return entry.nodes.filter((node) => wanted.has(node.id))
}

export function copySelection() {
  const active = activeEntry()
  if (active === null) return
  const roots = topSelection(active.entry, designStore.get().selection)
  if (roots.length > 0) clipboard = subtree(active.entry, roots)
}

function pasteNodes(nodes: readonly DesignNode[], offset: number) {
  const active = activeEntry()
  if (active === null || nodes.length === 0) return
  const ids = new Set(nodes.map((node) => node.id))
  const fresh = remapIds(nodes)
  const roots: string[] = []
  const ops: NodeOp[] = fresh.map((node, at) => {
    const source = nodes[at] as DesignNode
    if (source.parent !== null && ids.has(source.parent)) return { op: "insert", node }
    const parent = source.parent !== null && active.entry.index.byId.has(source.parent) ? source.parent : null
    roots.push(node.id)
    return { op: "insert", node: { ...node, parent, x: node.x + offset, y: node.y + offset } }
  })
  if (commit(active.page, ops)) select(roots, active.page)
}

export function pasteClipboard() {
  pasteNodes(clipboard, 16)
}

export function duplicateSelection() {
  const active = activeEntry()
  if (active === null) return
  const roots = topSelection(active.entry, designStore.get().selection)
  pasteNodes(subtree(active.entry, roots), 16)
}

export function nudge(dx: number, dy: number) {
  const active = activeEntry()
  if (active === null) return
  const moving = topSelection(active.entry, designStore.get().selection).filter((node) => !node.locked && !inAutoLayout(active.entry.index, node))
  if (moving.length === 0) return
  commit(
    active.page,
    moving.map((node) => ({ op: "update", id: node.id, set: { x: node.x + dx, y: node.y + dy } })),
    "nudge",
  )
}

export function selectAll() {
  const active = activeEntry()
  if (active === null) return
  const [first] = designStore.get().selection
  const parent = first === undefined ? null : (active.entry.index.byId.get(first)?.parent ?? null)
  select(
    childrenOf(active.entry.index, parent).map((node) => node.id),
    active.page,
  )
}

export function setBreakpoint(page: number, node: DesignNode, breakpoint: Breakpoint) {
  const size = breakpointSize(breakpoint)
  commit(page, [{ op: "update", id: node.id, set: { frame: { breakpoint }, ...(size === null ? {} : size) } }])
}

async function insertionPage(): Promise<number | null> {
  const state = designStore.get()
  let page = state.activePage ?? state.pages[0]?.id ?? null
  if (page === null) page = (await addPage("Page 1"))?.id ?? null
  if (page === null) return null
  await ensurePages([page])
  return page
}

function frameAt(entry: PageEntry, x: number, y: number): DesignNode | undefined {
  return childrenOf(entry.index, null).find((node) => node.kind === "frame" && node.visible && contains(node, x, y))
}

function pageWithFrameAt(active: number, x: number, y: number): number {
  const { cache, pages } = designStore.get()
  const order = [active, ...pages.map((page) => page.id).filter((id) => id !== active)]
  return (
    order.find((id) => {
      const entry = cache.get(id)
      return entry !== undefined && frameAt(entry, x, y) !== undefined
    }) ?? active
  )
}

export async function insertNodes(nodes: readonly DesignNode[]) {
  const active = await insertionPage()
  if (active === null) return
  const view = viewportSize()
  const center = toWorld(cameraStore.get(), view.width / 2, view.height / 2)
  const [selected] = designStore.get().selection
  const page = selected === undefined ? pageWithFrameAt(active, center.x, center.y) : active
  const entry = designStore.get().cache.get(page)
  if (entry === undefined) return
  const fresh = remapIds(nodes)
  const root = fresh.find((node) => node.parent === null)
  if (root === undefined) return
  const target = selected === undefined ? undefined : entry.index.byId.get(selected)
  const under = target === undefined ? frameAt(entry, center.x, center.y) : [target, ...ancestors(entry.index, target.id)].find((node) => node.kind === "frame")
  const primary = target === undefined && under === undefined ? childrenOf(entry.index, null).find((node) => node.kind === "frame" && node.visible) : undefined
  const container = under ?? primary
  const area = container === undefined ? null : absoluteRect(entry.index, container.id)
  const fit = (start: number, size: number, offset: number, room: number) => Math.round(Math.max(0, Math.min(start - offset, room - size)))
  const middle = (size: number, room: number) => Math.round(Math.max(0, (room - size) / 2))
  const x = area === null || container === undefined ? Math.round(center.x - root.width / 2) : primary !== undefined ? middle(root.width, container.width) : fit(center.x - root.width / 2, root.width, area.x, container.width)
  const y = area === null || container === undefined ? Math.round(center.y - root.height / 2) : primary !== undefined ? middle(root.height, container.height) : fit(center.y - root.height / 2, root.height, area.y, container.height)
  const ops: NodeOp[] = fresh.map((node) => (node.id === root.id ? { op: "insert", node: { ...node, parent: container?.id ?? null, x, y } } : { op: "insert", node }))
  if (commit(page, ops)) select([root.id], page)
}

export async function insertForeign(nodes: readonly DesignNode[]) {
  const page = await insertionPage()
  if (page === null || nodes.length === 0) return
  const fresh = remapIds(nodes)
  const roots = fresh.filter((node) => node.parent === null)
  const minX = Math.min(...roots.map((node) => node.x))
  const minY = Math.min(...roots.map((node) => node.y))
  const width = Math.max(...roots.map((node) => node.x + node.width)) - minX
  const height = Math.max(...roots.map((node) => node.y + node.height)) - minY
  const view = viewportSize()
  const center = toWorld(cameraStore.get(), view.width / 2, view.height / 2)
  const dx = Math.round(center.x - width / 2 - minX)
  const dy = Math.round(center.y - height / 2 - minY)
  const ops: NodeOp[] = fresh.map((node) => ({ op: "insert", node: node.parent === null ? { ...node, x: node.x + dx, y: node.y + dy } : node }))
  if (commit(page, ops)) select(roots.map((node) => node.id), page)
}

export function insertStarter(build: () => DesignNode[]) {
  void insertNodes(build())
}

export function insertComponent(item: LibraryItem) {
  const root = item.nodes.find((node) => node.parent === null)
  if (root === undefined) return
  void insertNodes([
    {
      id: newNodeId(),
      parent: null,
      name: item.name,
      kind: "instance",
      x: 0,
      y: 0,
      width: root.width,
      height: root.height,
      visible: true,
      locked: false,
      style: { fill: null, stroke: null, radius: root.style.radius, opacity: 1 },
      frame: null,
      layout: null,
      text: null,
      code: null,
      component: item.id,
      asset: null,
    },
  ])
}

export function insertAsset(asset: Asset, width = 320, height = 240) {
  void insertNodes([
    {
      id: newNodeId(),
      parent: null,
      name: asset.name,
      kind: "image",
      x: 0,
      y: 0,
      width,
      height,
      visible: true,
      locked: false,
      style: { fill: null, stroke: null, radius: 0, opacity: 1 },
      frame: null,
      layout: null,
      text: null,
      code: null,
      component: null,
      asset: asset.id,
    },
  ])
}

export function frameRect(page: number, id: string) {
  const entry = designStore.get().cache.get(page)
  return entry === undefined ? null : absoluteRect(entry.index, id)
}
