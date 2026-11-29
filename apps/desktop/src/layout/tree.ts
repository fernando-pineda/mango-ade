export type SessionKey = string
export type Direction = "left" | "right" | "up" | "down"
export type Axis = "row" | "column"

export type Pane = { kind: "pane"; id: string; session: SessionKey }
export type Split = { kind: "split"; id: string; axis: Axis; ratio: number; first: Layout; second: Layout }
export type Layout = Pane | Split

export type Rect = { x: number; y: number; width: number; height: number }

const MIN_RATIO = 0.1
const MAX_RATIO = 0.9

let counter = 0

function nextId(prefix: string): string {
  counter += 1
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`
}

export function single(session: SessionKey): Pane {
  return { kind: "pane", id: nextId("p"), session }
}

export function clampRatio(ratio: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio))
}

function mapPane(layout: Layout, paneId: string, change: (pane: Pane) => Layout): Layout {
  if (layout.kind === "pane") return layout.id === paneId ? change(layout) : layout
  const first = mapPane(layout.first, paneId, change)
  const second = mapPane(layout.second, paneId, change)
  return first === layout.first && second === layout.second ? layout : { ...layout, first, second }
}

export function split(layout: Layout, paneId: string, edge: Direction, session: SessionKey): { layout: Layout; pane: Pane } | null {
  if (!findPane(layout, paneId)) return null
  const added = single(session)
  const axis: Axis = edge === "left" || edge === "right" ? "row" : "column"
  const addedFirst = edge === "left" || edge === "up"
  const next = mapPane(layout, paneId, (pane) => ({
    kind: "split",
    id: nextId("s"),
    axis,
    ratio: 0.5,
    first: addedFirst ? added : pane,
    second: addedFirst ? pane : added,
  }))
  return { layout: next, pane: added }
}

export function remove(layout: Layout, paneId: string): Layout | null {
  if (layout.kind === "pane") return null
  if (layout.first.kind === "pane" && layout.first.id === paneId) return layout.second
  if (layout.second.kind === "pane" && layout.second.id === paneId) return layout.first
  const first = remove(layout.first, paneId)
  if (first) return { ...layout, first }
  const second = remove(layout.second, paneId)
  if (second) return { ...layout, second }
  return null
}

export function replace(layout: Layout, paneId: string, session: SessionKey): Layout {
  return mapPane(layout, paneId, (pane) => ({ ...pane, session }))
}

export function resize(layout: Layout, splitId: string, ratio: number): Layout {
  if (layout.kind === "pane") return layout
  if (layout.id === splitId) return { ...layout, ratio: clampRatio(ratio) }
  const first = resize(layout.first, splitId, ratio)
  const second = resize(layout.second, splitId, ratio)
  return first === layout.first && second === layout.second ? layout : { ...layout, first, second }
}

export function panes(layout: Layout): Pane[] {
  return layout.kind === "pane" ? [layout] : [...panes(layout.first), ...panes(layout.second)]
}

export function findPane(layout: Layout, paneId: string): Pane | undefined {
  return panes(layout).find((pane) => pane.id === paneId)
}

export function paneShowing(layout: Layout, session: SessionKey): Pane | undefined {
  return panes(layout).find((pane) => pane.session === session)
}

function splitArea(layout: Split, area: Rect): [Rect, Rect] {
  if (layout.axis === "row") {
    const width = area.width * layout.ratio
    return [
      { ...area, width },
      { ...area, x: area.x + width, width: area.width - width },
    ]
  }
  const height = area.height * layout.ratio
  return [
    { ...area, height },
    { ...area, y: area.y + height, height: area.height - height },
  ]
}

export function rects(layout: Layout, area: Rect = { x: 0, y: 0, width: 1, height: 1 }): Map<string, Rect> {
  if (layout.kind === "pane") return new Map([[layout.id, area]])
  const [firstArea, secondArea] = splitArea(layout, area)
  return new Map([...rects(layout.first, firstArea), ...rects(layout.second, secondArea)])
}

export type Divider = { splitId: string; axis: Axis; area: Rect; ratio: number }

export function dividers(layout: Layout, area: Rect = { x: 0, y: 0, width: 1, height: 1 }): Divider[] {
  if (layout.kind === "pane") return []
  const [firstArea, secondArea] = splitArea(layout, area)
  return [
    { splitId: layout.id, axis: layout.axis, area, ratio: layout.ratio },
    ...dividers(layout.first, firstArea),
    ...dividers(layout.second, secondArea),
  ]
}

const EPSILON = 1e-9

function overlap(startA: number, lengthA: number, startB: number, lengthB: number): number {
  return Math.min(startA + lengthA, startB + lengthB) - Math.max(startA, startB)
}

export function neighbor(layout: Layout, paneId: string, direction: Direction): string | null {
  const all = rects(layout)
  const from = all.get(paneId)
  if (!from) return null
  let best: { id: string; distance: number; shared: number } | null = null
  for (const [id, rect] of all) {
    if (id === paneId) continue
    const horizontal = direction === "left" || direction === "right"
    const shared = horizontal
      ? overlap(from.y, from.height, rect.y, rect.height)
      : overlap(from.x, from.width, rect.x, rect.width)
    if (shared <= EPSILON) continue
    const distance =
      direction === "right"
        ? rect.x - (from.x + from.width)
        : direction === "left"
          ? from.x - (rect.x + rect.width)
          : direction === "down"
            ? rect.y - (from.y + from.height)
            : from.y - (rect.y + rect.height)
    if (distance < -EPSILON) continue
    if (!best || distance < best.distance - EPSILON || (Math.abs(distance - best.distance) <= EPSILON && shared > best.shared)) {
      best = { id, distance, shared }
    }
  }
  return best?.id ?? null
}

export function prune(layout: Layout, live: ReadonlySet<SessionKey>): Layout | null {
  if (layout.kind === "pane") return live.has(layout.session) ? layout : null
  const first = prune(layout.first, live)
  const second = prune(layout.second, live)
  if (!first) return second
  if (!second) return first
  return first === layout.first && second === layout.second ? layout : { ...layout, first, second }
}
