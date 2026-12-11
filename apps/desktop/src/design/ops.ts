import type { DesignNode, NodeOp, NodePatch } from "./types"
import { nodeProblem } from "./validate"

export class DesignOpError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return patch
  const merged: Record<string, unknown> = isObject(target) ? { ...target } : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      if (key in merged) merged[key] = null
    } else {
      merged[key] = mergePatch(merged[key], value)
    }
  }
  return merged
}

function siblingPosition(nodes: readonly DesignNode[], parent: string | null, index: number | null | undefined): number {
  if (index === null || index === undefined) return nodes.length
  let seen = 0
  for (let at = 0; at < nodes.length; at += 1) {
    if ((nodes[at]?.parent ?? null) !== parent) continue
    if (seen === index) return at
    seen += 1
  }
  return nodes.length
}

export function siblingIndex(nodes: readonly DesignNode[], id: string): number {
  const node = nodes.find((candidate) => candidate.id === id)
  if (node === undefined) return -1
  let index = 0
  for (const candidate of nodes) {
    if (candidate.id === id) return index
    if (candidate.parent === node.parent) index += 1
  }
  return -1
}

export function subtreeIds(nodes: readonly DesignNode[], root: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (node.parent === null) continue
    const list = children.get(node.parent)
    if (list === undefined) children.set(node.parent, [node.id])
    else list.push(node.id)
  }
  const found = new Set<string>()
  const stack = [root]
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || found.has(id)) continue
    found.add(id)
    stack.push(...(children.get(id) ?? []))
  }
  return found
}

function validated(node: DesignNode): DesignNode {
  const problem = nodeProblem(node)
  if (problem !== null) throw new DesignOpError(problem)
  return node
}

function insertAt(nodes: DesignNode[], node: DesignNode, index: number | null | undefined) {
  if (nodes.some((existing) => existing.id === node.id)) throw new DesignOpError(`node id ${node.id} is already used on this page`)
  if (node.parent !== null && !nodes.some((existing) => existing.id === node.parent)) throw new DesignOpError(`no node ${node.parent} on this page`)
  nodes.splice(siblingPosition(nodes, node.parent, index), 0, node)
}

function position(nodes: readonly DesignNode[], id: string): number {
  const at = nodes.findIndex((node) => node.id === id)
  if (at < 0) throw new DesignOpError(`no node ${id} on this page`)
  return at
}

function inversePatch(current: unknown, set: Record<string, unknown>): Record<string, unknown> {
  const source = isObject(current) ? current : {}
  const previous: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(set)) {
    const before = source[key]
    previous[key] = isObject(value) && isObject(before) ? inversePatch(before, value) : (before ?? null)
  }
  return previous
}

function patchedNode(node: DesignNode, set: NodePatch): DesignNode {
  if ("id" in set || "parent" in set) throw new DesignOpError(`node ${node.id}: change the parent with a move op; ids never change`)
  return mergePatch(node, set) as DesignNode
}

export type Applied = { nodes: DesignNode[]; inverse: NodeOp[] }

export function applyOps(source: readonly DesignNode[], ops: readonly NodeOp[]): Applied {
  const nodes = [...source]
  const inverse: NodeOp[] = []
  for (const op of ops) {
    switch (op.op) {
      case "insert": {
        insertAt(nodes, validated(op.node), op.index)
        inverse.unshift({ op: "delete", id: op.node.id })
        break
      }
      case "update": {
        const at = position(nodes, op.id)
        const current = nodes[at] as DesignNode
        nodes[at] = validated(patchedNode(current, op.set))
        inverse.unshift({ op: "update", id: op.id, set: inversePatch(current, op.set) })
        break
      }
      case "delete": {
        position(nodes, op.id)
        const doomed = subtreeIds(nodes, op.id)
        const removed = nodes.filter((node) => doomed.has(node.id))
        const root = removed.find((node) => node.id === op.id) as DesignNode
        const restore: NodeOp[] = [{ op: "insert", node: root, index: siblingIndex(nodes, op.id) }]
        for (const node of removed) if (node.id !== op.id) restore.push({ op: "insert", node, index: null })
        for (let at = nodes.length - 1; at >= 0; at -= 1) if (doomed.has((nodes[at] as DesignNode).id)) nodes.splice(at, 1)
        inverse.unshift(...restore)
        break
      }
      case "move": {
        const at = position(nodes, op.id)
        if (op.parent !== null && subtreeIds(nodes, op.id).has(op.parent)) throw new DesignOpError(`node ${op.id} cannot move inside itself`)
        const current = nodes[at] as DesignNode
        const back: NodeOp = { op: "move", id: op.id, parent: current.parent, index: siblingIndex(nodes, op.id) }
        nodes.splice(at, 1)
        insertAt(nodes, { ...current, parent: op.parent }, op.index)
        inverse.unshift(back)
        break
      }
    }
  }
  return { nodes, inverse }
}
