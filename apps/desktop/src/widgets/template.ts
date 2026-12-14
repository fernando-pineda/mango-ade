import { isObject, type Json, type JsonObject } from "./schema"

const MAX_SAFE = Number.MAX_SAFE_INTEGER

export type Scope = { state: Json; data: Json; item?: Json; index?: number }

function child(value: Json, segment: string): Json | undefined {
  if (Array.isArray(value)) return /^\d+$/.test(segment) ? value[Number(segment)] : undefined
  if (isObject(value)) return Object.hasOwn(value, segment) ? value[segment] : undefined
  return undefined
}

export function lookup(scope: Scope, path: string): Json | undefined {
  const [root, ...segments] = path.trim().split(".")
  let current: Json | undefined
  switch (root) {
    case "state":
      current = scope.state
      break
    case "data":
      current = scope.data
      break
    case "item":
      current = scope.item
      break
    case "index":
      return scope.index
    default:
      return undefined
  }
  for (const [position, segment] of segments.entries()) {
    if (current === undefined) return undefined
    if (segment === "length" && position === segments.length - 1) {
      if (Array.isArray(current)) return current.length
      if (typeof current === "string") return Array.from(current).length
    }
    current = child(current, segment)
  }
  return current
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) <= MAX_SAFE) return value.toFixed(0)
  return String(value)
}

export function display(value: Json | undefined): string {
  if (typeof value === "string") return value
  if (typeof value === "number") return formatNumber(value)
  if (typeof value === "boolean") return String(value)
  return ""
}

export function render(template: string, scope: Scope): string {
  let out = ""
  let rest = template
  for (;;) {
    const start = rest.indexOf("{{")
    if (start < 0) return out + rest
    out += rest.slice(0, start)
    const after = rest.slice(start + 2)
    const end = after.indexOf("}}")
    if (end < 0) return out + rest.slice(start)
    out += display(lookup(scope, after.slice(0, end)))
    rest = after.slice(end + 2)
  }
}

export function resolve(value: Json, scope: Scope): Json {
  if (typeof value === "string") return render(value, scope)
  if (Array.isArray(value)) return value.map((item) => resolve(item, scope))
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, scope)]))
  return value
}

export function truthy(value: Json | undefined): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") return value !== ""
  if (Array.isArray(value)) return value.length > 0
  return true
}

export function numberOf(value: Json | undefined, scope: Scope): number | null {
  if (typeof value === "number") return value
  if (typeof value !== "string") return null
  const rendered = render(value, scope).trim()
  if (rendered === "") return null
  const parsed = Number(rendered)
  return Number.isFinite(parsed) ? parsed : null
}

export function series(value: Json | undefined, scope: Scope): Json[] {
  if (Array.isArray(value)) return value
  if (typeof value === "string") {
    const found = lookup(scope, value)
    return Array.isArray(found) ? found : []
  }
  return []
}

export function visible(node: JsonObject, scope: Scope): boolean {
  const condition = node.when
  if (!isObject(condition) || typeof condition.path !== "string") return true
  const value = lookup(scope, condition.path)
  let shown = Object.hasOwn(condition, "equals") ? jsonEqual(value ?? null, condition.equals ?? null) : truthy(value)
  if (condition.not === true) shown = !shown
  return shown
}

export function jsonEqual(left: Json, right: Json): boolean {
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => jsonEqual(item, right[index] ?? null))
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left)
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key] ?? null, right[key] ?? null))
  }
  return left === right
}

export class WidgetActionError extends Error {}

export function statePath(path: string): string[] {
  const trimmed = path.trim()
  return (trimmed.startsWith("state.") ? trimmed.slice(6) : trimmed).split(".")
}

function get(value: Json, segments: readonly string[]): Json | undefined {
  let current: Json | undefined = value
  for (const segment of segments) {
    if (current === undefined) return undefined
    current = child(current, segment)
  }
  return current
}

function set(root: Json, segments: readonly string[], value: Json): Json {
  const [first, ...rest] = segments
  if (first === undefined || first === "") throw new WidgetActionError("empty state path")
  if (Array.isArray(root)) {
    const index = /^\d+$/.test(first) ? Number(first) : -1
    if (index < 0 || index >= root.length) throw new WidgetActionError(`state list index ${first} is out of range`)
    const next = [...root]
    next[index] = rest.length === 0 ? value : set(root[index] ?? null, rest, value)
    return next
  }
  if (!isObject(root)) throw new WidgetActionError(`state path segment ${first} is inside a value that is not an object or a list`)
  const existing = Object.hasOwn(root, first) ? root[first] : undefined
  return { ...root, [first]: rest.length === 0 ? value : set(existing === undefined ? {} : existing, rest, value) }
}

export function applyAction(state: Json, action: JsonObject): { state: Json; changed: boolean } {
  const base = isObject(state) ? state : {}
  const path = typeof action.path === "string" ? action.path : ""
  switch (action.type) {
    case "increment": {
      const segments = statePath(path)
      const current = get(base, segments)
      if (current !== undefined && current !== null && typeof current !== "number") throw new WidgetActionError(`state ${path} is not a number`)
      let next = (current ?? 0) + (typeof action.delta === "number" ? action.delta : 1)
      if (typeof action.min === "number") next = Math.max(next, action.min)
      if (typeof action.max === "number") next = Math.min(next, action.max)
      return { state: set(base, segments, next), changed: true }
    }
    case "set_state":
      return { state: set(base, statePath(path), action.value ?? null), changed: true }
    case "toggle_state": {
      const segments = statePath(path)
      const current = get(base, segments)
      if (current !== undefined && current !== null && typeof current !== "boolean") throw new WidgetActionError(`state ${path} is not true or false`)
      return { state: set(base, segments, current !== true), changed: true }
    }
    default:
      return { state, changed: false }
  }
}
