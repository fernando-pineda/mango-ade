import type { DesignNode, Rect } from "./types"

export type PageIndex = {
  byId: ReadonlyMap<string, DesignNode>
  children: ReadonlyMap<string | null, readonly DesignNode[]>
}

const NO_CHILDREN: readonly DesignNode[] = []

export function indexNodes(nodes: readonly DesignNode[]): PageIndex {
  const byId = new Map<string, DesignNode>()
  const children = new Map<string | null, DesignNode[]>()
  for (const node of nodes) {
    byId.set(node.id, node)
    const list = children.get(node.parent)
    if (list === undefined) children.set(node.parent, [node])
    else list.push(node)
  }
  return { byId, children }
}

export function childrenOf(index: PageIndex, parent: string | null): readonly DesignNode[] {
  return index.children.get(parent) ?? NO_CHILDREN
}

export function ancestors(index: PageIndex, id: string): DesignNode[] {
  const chain: DesignNode[] = []
  let current = index.byId.get(id)?.parent ?? null
  while (current !== null && chain.length < 64) {
    const node = index.byId.get(current)
    if (node === undefined) break
    chain.push(node)
    current = node.parent
  }
  return chain
}

export function absoluteRect(index: PageIndex, id: string): Rect | null {
  const node = index.byId.get(id)
  if (node === undefined) return null
  let x = node.x
  let y = node.y
  for (const parent of ancestors(index, id)) {
    x += parent.x
    y += parent.y
  }
  return { x, y, width: node.width, height: node.height }
}

export function inAutoLayout(index: PageIndex, node: DesignNode): boolean {
  return node.parent !== null && index.byId.get(node.parent)?.layout != null
}

export function topLevelOf(index: PageIndex, id: string): DesignNode | null {
  const chain = ancestors(index, id)
  return chain.at(-1) ?? index.byId.get(id) ?? null
}

export function selectable(index: PageIndex, id: string, deep: boolean): string {
  if (deep) return id
  const chain = [index.byId.get(id), ...ancestors(index, id)].filter((node): node is DesignNode => node !== undefined)
  const top = chain.length - 1
  return chain[Math.max(0, top - 1)]?.id ?? id
}

export type LayerRow = { node: DesignNode; depth: number; expandable: boolean; expanded: boolean }

export function layerRows(index: PageIndex, expanded: ReadonlySet<string>): LayerRow[] {
  const rows: LayerRow[] = []
  const visit = (parent: string | null, depth: number) => {
    const list = childrenOf(index, parent)
    for (let at = list.length - 1; at >= 0; at -= 1) {
      const node = list[at] as DesignNode
      const kids = childrenOf(index, node.id).length > 0
      const open = kids && expanded.has(node.id)
      rows.push({ node, depth, expandable: kids, expanded: open })
      if (open) visit(node.id, depth + 1)
    }
  }
  visit(null, 0)
  return rows
}

export function unionRect(rects: readonly Rect[]): Rect | null {
  const [first, ...rest] = rects
  if (first === undefined) return null
  let left = first.x
  let top = first.y
  let right = first.x + first.width
  let bottom = first.y + first.height
  for (const rect of rest) {
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}
