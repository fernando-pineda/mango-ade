export const CUSTOM_FORMAT = 1
export const RENDER_BUDGET = 1500
export const MAX_EACH_ITEMS = 100
export const MAX_TABLE_ROWS = 200
export const MAX_TABLE_COLUMNS = 12
export const MAX_TEXT = 2000
export const MAX_SEND = 500
const MAX_LABEL = 80
const MAX_URL = 2048
const CACHE_SIZE = 64
const RESERVED = new Set(["__proto__", "constructor", "prototype"])
const BINDING = /\{\{\s*([^{}]*?)\s*\}\}/g
const SINGLE = /^\s*\{\{\s*([^{}]*?)\s*\}\}\s*$/

export type Scope = Readonly<Record<string, unknown>>
export type TemplateNode = { readonly type: string; readonly [field: string]: unknown }

const cache = new Map<string, TemplateNode | null>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isNode(value: unknown): value is TemplateNode {
  return isRecord(value) && typeof value.type === "string"
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

export function parseTemplate(text: string): TemplateNode | null {
  const cached = cache.get(text)
  if (cached !== undefined) return cached
  const parsed = parseJson(text)
  const node = isNode(parsed) ? parsed : null
  if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value ?? "")
  cache.set(text, node)
  return node
}

export function parseData(text: string): Scope {
  const parsed = parseJson(text)
  return isRecord(parsed) ? parsed : {}
}

function child(value: unknown, segment: string): unknown {
  if (RESERVED.has(segment)) return undefined
  if (Array.isArray(value)) return /^\d+$/.test(segment) ? value[Number(segment)] : undefined
  return isRecord(value) && Object.hasOwn(value, segment) ? value[segment] : undefined
}

export function resolvePath(scope: Scope, path: string): unknown {
  const segments = path.split(".")
  if (segments.some((segment) => segment === "" || RESERVED.has(segment))) return undefined
  return segments.reduce<unknown>((value, segment) => child(value, segment), scope)
}

export function display(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : ""
  if (typeof value === "boolean") return value ? "true" : "false"
  return ""
}

export function interpolate(text: unknown, scope: Scope): string {
  if (typeof text !== "string") return ""
  return text.replace(BINDING, (_, path: string) => display(resolvePath(scope, path))).slice(0, MAX_TEXT)
}

export function bind(value: unknown, scope: Scope): unknown {
  if (typeof value !== "string") return value
  const single = SINGLE.exec(value)
  return single?.[1] === undefined ? interpolate(value, scope) : resolvePath(scope, single[1])
}

export function truthy(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value)
}

export function visible(node: TemplateNode, scope: Scope): boolean {
  return node.when === undefined || truthy(bind(node.when, scope))
}

export function amount(value: unknown, scope: Scope): number | null {
  const bound = bind(value, scope)
  const number = typeof bound === "string" && bound.trim() !== "" ? Number(bound) : bound
  return typeof number === "number" && Number.isFinite(number) ? number : null
}

export function list(value: unknown, scope: Scope): readonly unknown[] {
  const bound = bind(value, scope)
  return Array.isArray(bound) ? bound : []
}

export function safeUrl(value: unknown, scope: Scope): URL | null {
  const raw = display(bind(value, scope)).trim()
  if (raw === "" || raw.length > MAX_URL) return null
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url : null
  } catch {
    return null
  }
}

function clean(text: string, max: number): string {
  return text.replace(/[\s"[\]]+/g, " ").trim().slice(0, max)
}

export function buttonMessage(label: string, component: string, send: string): string {
  return `[Button "${clean(label, MAX_LABEL) || "Send"}" in ${clean(component, MAX_LABEL)}] ${send.replace(/\s+/g, " ").trim().slice(0, MAX_SEND)}`
}

export function children(node: TemplateNode): readonly unknown[] {
  return Array.isArray(node.children) ? node.children : []
}

export function alias(node: TemplateNode): string {
  return typeof node.as === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(node.as) && !RESERVED.has(node.as) ? node.as : "item"
}
