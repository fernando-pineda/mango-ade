import type { LayerRow, PageIndex } from "./tree"
import { childrenOf } from "./tree"
import type { DesignNode } from "./types"

export function slotAt(offset: number, rowHeight: number, count: number): number {
  return Math.max(0, Math.min(count, Math.round(offset / rowHeight)))
}

export function finalIndex(from: number, slot: number): number {
  return slot > from ? slot - 1 : slot
}

export type LayerDrop = { parent: string | null; index: number; mode: "above" | "below" | "inside"; target: string }

export function layerDrop(rows: readonly LayerRow[], row: number, fraction: number, index: PageIndex, dragged: string, inside: ReadonlySet<string>): LayerDrop | null {
  const target = rows[row]?.node
  if (target === undefined || target.id === dragged || inside.has(target.id)) return null
  const container = target.kind === "frame" || target.kind === "group"
  if (container && fraction > 0.3 && fraction < 0.7) {
    return { parent: target.id, index: childrenOf(index, target.id).filter((node) => node.id !== dragged).length, mode: "inside", target: target.id }
  }
  const siblings = childrenOf(index, target.parent).filter((node: DesignNode) => node.id !== dragged)
  const at = siblings.findIndex((node) => node.id === target.id)
  return fraction <= 0.5 ? { parent: target.parent, index: at + 1, mode: "above", target: target.id } : { parent: target.parent, index: at, mode: "below", target: target.id }
}
