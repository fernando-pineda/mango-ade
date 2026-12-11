import { newNodeId } from "./ids"
import type { AutoLayout, DesignNode, Shadow } from "./types"
import { normalizePaths, parsePathData, svgToPaths } from "./vector-math"

type Rgba = { r: number; g: number; b: number; a: number }
type FigPaint = { kind: "solid"; color: Rgba; opacity: number } | { kind: "linear" | "radial"; stops: { color: Rgba; position: number }[]; angle: number; opacity: number }
type FigEffect = { inner: boolean; color: Rgba; x: number; y: number; radius: number; spread: number }
export type FigNode = {
  type: string
  name: string
  visible: boolean
  x: number
  y: number
  width: number
  height: number
  opacity: number
  fills: FigPaint[]
  strokes: FigPaint[]
  strokeWeight: number
  radius: number
  corners: [number, number, number, number] | null
  effects: FigEffect[]
  clip: boolean
  text: { characters: string; fontSize: number; fontFamily: string; fontWeight: number; lineHeightPx: number | null; letterSpacing: number; align: "left" | "center" | "right" | "justify" } | null
  layout: { direction: "row" | "column"; gap: number; padding: [number, number, number, number]; align: AutoLayout["align"]; justify: AutoLayout["justify"]; wrap: boolean } | null
  paths: string[]
  children: FigNode[]
}

const CONTAINERS = new Set(["FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION", "SYMBOL", "CANVAS"])
const VECTORS = new Set(["VECTOR", "BOOLEAN_OPERATION", "STAR", "LINE", "REGULAR_POLYGON", "POLYGON"])
const MAX_NODES = 3000

function fontStack(family: string): string {
  return /sans-serif|serif|monospace/.test(family) ? family : `${family}, ui-sans-serif, system-ui, sans-serif`
}

function hex(value: number): string {
  return Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, "0")
}

function css(color: Rgba, opacity = 1): string {
  const alpha = color.a * opacity
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}${alpha >= 0.999 ? "" : hex(alpha)}`
}

function paintCss(paint: FigPaint): string {
  if (paint.kind === "solid") return css(paint.color, paint.opacity)
  const stops = paint.stops.map((stop) => `${css(stop.color, paint.opacity)} ${String(Math.round(stop.position * 1000) / 10)}%`).join(", ")
  return paint.kind === "radial" ? `radial-gradient(circle at 50% 50%, ${stops})` : `linear-gradient(${String(Math.round(paint.angle))}deg, ${stops})`
}

function weightOf(style: string): number {
  const lower = style.toLowerCase().replace(/[\s-]/g, "")
  const table: [string, number][] = [["thin", 100], ["extralight", 200], ["ultralight", 200], ["light", 300], ["medium", 500], ["semibold", 600], ["demibold", 600], ["extrabold", 800], ["ultrabold", 800], ["bold", 700], ["black", 900], ["heavy", 900]]
  return table.find(([name]) => lower.includes(name))?.[1] ?? 400
}

function angleFromHandles(start: { x: number; y: number } | undefined, end: { x: number; y: number } | undefined): number {
  if (start === undefined || end === undefined) return 180
  return (Math.atan2(end.x - start.x, -(end.y - start.y)) * 180) / Math.PI
}

function base(name: string, kind: DesignNode["kind"], parent: string | null, fig: FigNode): DesignNode {
  return { id: newNodeId(), parent, name: name.slice(0, 128) || kind, kind, x: Math.round(fig.x * 100) / 100, y: Math.round(fig.y * 100) / 100, width: Math.max(1, Math.round(fig.width * 100) / 100), height: Math.max(1, Math.round(fig.height * 100) / 100), visible: fig.visible, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null }
}

function convert(fig: FigNode, parent: string | null, parentLayout: boolean, out: DesignNode[], root: boolean) {
  if (out.length >= MAX_NODES) return
  const container = CONTAINERS.has(fig.type) || fig.children.length > 0
  const kind: DesignNode["kind"] = fig.text !== null ? "text" : fig.paths.length > 0 && !container ? "vector" : fig.type === "ELLIPSE" ? "ellipse" : container ? (root && fig.type !== "GROUP" ? "frame" : "group") : "rect"
  const node = base(fig.name, kind, parent, fig)
  const fill = fig.fills[fig.fills.length - 1]
  const stroke = fig.strokes[0]
  node.style = {
    fill: fill === undefined ? null : paintCss(fill),
    stroke: stroke === undefined || fig.strokeWeight <= 0 || stroke.kind !== "solid" ? null : { color: css(stroke.color, stroke.opacity), width: fig.strokeWeight },
    radius: kind === "ellipse" ? 0 : Math.max(0, fig.radius),
    opacity: Math.min(1, Math.max(0, fig.opacity)),
    ...(fig.corners === null || kind === "ellipse" ? {} : { corners: fig.corners }),
  }
  const shadows: Shadow[] = fig.effects.slice(0, 8).map((effect) => ({ x: effect.x, y: effect.y, blur: effect.radius, spread: effect.spread, color: css(effect.color), inset: effect.inner }))
  if (shadows.length > 0) node.style.shadows = shadows
  if (kind === "frame") node.frame = { breakpoint: "custom", clip: fig.clip }
  if (fig.text !== null) {
    node.style.fill = fill === undefined ? "#000000" : paintCss(fill)
    node.style.stroke = null
    node.text = { content: fig.text.characters, fontSize: fig.text.fontSize, fontWeight: fig.text.fontWeight, lineHeight: fig.text.lineHeightPx === null ? 1.2 : Math.round((fig.text.lineHeightPx / Math.max(1, fig.text.fontSize)) * 1000) / 1000, align: fig.text.align, fontFamily: fontStack(fig.text.fontFamily) }
    if (fig.text.letterSpacing !== 0) {
      node.text.letterSpacing = Math.round(fig.text.letterSpacing * 100) / 100
      node.text.letterSpacingUnit = "px"
    }
  }
  if (kind === "vector") {
    const paths = fig.paths.flatMap((d, at) => parsePathData(d, `p${String(at)}-`))
    node.vector = { viewBox: { width: Math.max(1, fig.width), height: Math.max(1, fig.height) }, paths, fillRule: "nonzero", strokeLinecap: "round", strokeLinejoin: "round" }
    if (stroke !== undefined && stroke.kind === "solid") node.style.stroke = { color: css(stroke.color, stroke.opacity), width: Math.max(fig.strokeWeight, 1) }
  }
  if (fig.layout !== null && (kind === "frame" || kind === "group")) node.layout = { mode: "flex", ...fig.layout }
  if (parentLayout) {
    node.x = 0
    node.y = 0
  }
  out.push(node)
  if (kind === "text" || kind === "vector") return
  for (const child of fig.children) if (child.visible) convert(child, node.id, node.layout !== null, out, false)
}

export function figToNodes(roots: readonly FigNode[]): DesignNode[] {
  const out: DesignNode[] = []
  const visible = roots.filter((root) => root.visible)
  const minX = Math.min(...visible.map((root) => root.x))
  const minY = Math.min(...visible.map((root) => root.y))
  for (const root of visible) convert({ ...root, x: root.x - minX, y: root.y - minY }, null, false, out, true)
  return out
}

type RestColor = { r: number; g: number; b: number; a: number }
type RestPaint = { type: string; visible?: boolean; opacity?: number; color?: RestColor; gradientStops?: { color: RestColor; position: number }[]; gradientHandlePositions?: { x: number; y: number }[] }
type RestNode = {
  type: string
  name?: string
  visible?: boolean
  opacity?: number
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null
  fills?: RestPaint[]
  strokes?: RestPaint[]
  strokeWeight?: number
  cornerRadius?: number
  rectangleCornerRadii?: [number, number, number, number]
  effects?: { type: string; visible?: boolean; color?: RestColor; offset?: { x: number; y: number }; radius?: number; spread?: number }[]
  clipsContent?: boolean
  characters?: string
  style?: { fontFamily?: string; fontWeight?: number; fontSize?: number; lineHeightPx?: number; letterSpacing?: number; textAlignHorizontal?: string }
  layoutMode?: string
  itemSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  primaryAxisAlignItems?: string
  counterAxisAlignItems?: string
  layoutWrap?: string
  fillGeometry?: { path: string }[]
  strokeGeometry?: { path: string }[]
  children?: RestNode[]
}

function restPaints(paints: readonly RestPaint[] | undefined): FigPaint[] {
  return (paints ?? []).flatMap((paint): FigPaint[] => {
    if (paint.visible === false) return []
    const opacity = paint.opacity ?? 1
    if (paint.type === "SOLID" && paint.color !== undefined) return [{ kind: "solid", color: paint.color, opacity }]
    if ((paint.type === "GRADIENT_LINEAR" || paint.type === "GRADIENT_RADIAL") && paint.gradientStops !== undefined) {
      const handles = paint.gradientHandlePositions ?? []
      return [{ kind: paint.type === "GRADIENT_RADIAL" ? "radial" : "linear", stops: paint.gradientStops, angle: angleFromHandles(handles[0], handles[1]), opacity }]
    }
    return []
  })
}

const ALIGN: Record<string, AutoLayout["align"]> = { MIN: "start", CENTER: "center", MAX: "end", BASELINE: "start", STRETCH: "stretch" }
const JUSTIFY: Record<string, AutoLayout["justify"]> = { MIN: "start", CENTER: "center", MAX: "end", SPACE_BETWEEN: "space_between" }
const TEXT_ALIGN: Record<string, "left" | "center" | "right" | "justify"> = { LEFT: "left", CENTER: "center", RIGHT: "right", JUSTIFIED: "justify" }

function fromRest(node: RestNode, parent: { x: number; y: number } | null): FigNode {
  const box = node.absoluteBoundingBox ?? { x: 0, y: 0, width: 1, height: 1 }
  const style = node.style
  const vector = VECTORS.has(node.type)
  return {
    type: node.type,
    name: node.name ?? node.type,
    visible: node.visible !== false,
    x: box.x - (parent?.x ?? 0),
    y: box.y - (parent?.y ?? 0),
    width: box.width,
    height: box.height,
    opacity: node.opacity ?? 1,
    fills: restPaints(node.fills),
    strokes: restPaints(node.strokes),
    strokeWeight: node.strokeWeight ?? 0,
    radius: node.cornerRadius ?? 0,
    corners: node.rectangleCornerRadii ?? null,
    effects: (node.effects ?? []).filter((effect) => effect.visible !== false && (effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW")).map((effect) => ({ inner: effect.type === "INNER_SHADOW", color: effect.color ?? { r: 0, g: 0, b: 0, a: 0.25 }, x: effect.offset?.x ?? 0, y: effect.offset?.y ?? 0, radius: effect.radius ?? 0, spread: effect.spread ?? 0 })),
    clip: node.clipsContent ?? false,
    text:
      node.type === "TEXT"
        ? { characters: node.characters ?? "", fontSize: style?.fontSize ?? 16, fontFamily: style?.fontFamily ?? "Inter", fontWeight: style?.fontWeight ?? 400, lineHeightPx: style?.lineHeightPx ?? null, letterSpacing: style?.letterSpacing ?? 0, align: TEXT_ALIGN[style?.textAlignHorizontal ?? "LEFT"] ?? "left" }
        : null,
    layout:
      node.layoutMode === "HORIZONTAL" || node.layoutMode === "VERTICAL"
        ? { direction: node.layoutMode === "HORIZONTAL" ? "row" : "column", gap: node.itemSpacing ?? 0, padding: [node.paddingTop ?? 0, node.paddingRight ?? 0, node.paddingBottom ?? 0, node.paddingLeft ?? 0], align: ALIGN[node.counterAxisAlignItems ?? "MIN"] ?? "start", justify: JUSTIFY[node.primaryAxisAlignItems ?? "MIN"] ?? "start", wrap: node.layoutWrap === "WRAP" }
        : null,
    paths: vector ? (node.fillGeometry?.length ? node.fillGeometry : (node.strokeGeometry ?? [])).map((geometry) => geometry.path) : [],
    children: (node.children ?? []).map((child) => fromRest(child, box)),
  }
}

export function figmaRestToNodes(json: unknown): DesignNode[] {
  const value = json as { document?: RestNode; nodes?: Record<string, { document?: RestNode } | null> }
  const documents = value.nodes !== undefined ? Object.values(value.nodes).flatMap((entry) => (entry?.document === undefined ? [] : [entry.document])) : value.document !== undefined ? [value.document] : []
  const roots = documents.flatMap((document) => (document.type === "DOCUMENT" ? (document.children ?? []).flatMap((page) => (page.type === "CANVAS" ? (page.children ?? []) : [page])) : document.type === "CANVAS" ? (document.children ?? []) : [document]))
  if (roots.length === 0) throw new Error("the Figma JSON has no frames or layers")
  return figToNodes(roots.map((root) => fromRest(root, null)))
}

export function figmaLink(url: string): { file: string; nodes: string | null } | null {
  const match = /figma\.com\/(?:file|design|proto)\/([A-Za-z0-9]+)/.exec(url)
  if (match?.[1] === undefined) return null
  const node = /[?&]node-id=([0-9]+[-:][0-9]+)/.exec(url)?.[1]?.replace("-", ":") ?? null
  return { file: match[1], nodes: node }
}

export type FigmaClipboard = { meta: { fileKey?: string; pasteID?: number; dataType?: string } | null; buffer: Uint8Array | null }

function base64Bytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ""))
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
  return bytes
}

function figmeta(value: string): FigmaClipboard["meta"] {
  try {
    return JSON.parse(new TextDecoder().decode(base64Bytes(value))) as FigmaClipboard["meta"]
  } catch {
    return null
  }
}

export function parseFigmaClipboard(html: string): FigmaClipboard | null {
  const meta = /\(figmeta\)([A-Za-z0-9+/=\s]+)\(\/figmeta\)/.exec(html)?.[1]
  const buffer = /\(figma\)([A-Za-z0-9+/=\s]+)\(\/figma\)/.exec(html)?.[1]
  if (meta === undefined && buffer === undefined) return null
  return { meta: meta === undefined ? null : figmeta(meta), buffer: buffer === undefined ? null : base64Bytes(buffer) }
}

class Reader {
  at = 0
  constructor(readonly data: Uint8Array) {}
  byte(): number {
    if (this.at >= this.data.length) throw new Error("the Figma data ended early")
    return this.data[this.at++] ?? 0
  }
  uint(): number {
    let value = 0
    let shift = 0
    for (;;) {
      const byte = this.byte()
      value += (byte & 127) * 2 ** shift
      shift += 7
      if ((byte & 128) === 0 || shift >= 35) return value
    }
  }
  int(): number {
    const value = this.uint()
    return value % 2 === 1 ? -((value + 1) / 2) : value / 2
  }
  float(): number {
    const first = this.byte()
    if (first === 0) return 0
    const bits = (first | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24)) >>> 0
    const view = new DataView(new ArrayBuffer(4))
    view.setUint32(0, ((bits << 23) | (bits >>> 9)) >>> 0)
    return view.getFloat32(0)
  }
  string(): string {
    const start = this.at
    while (this.byte() !== 0);
    return new TextDecoder().decode(this.data.subarray(start, this.at - 1))
  }
  long(): number {
    let value = 0
    let shift = 0
    for (;;) {
      const byte = this.byte()
      value += (byte & 127) * 2 ** shift
      shift += 7
      if ((byte & 128) === 0 || shift >= 63) return value
    }
  }
}

const MAX_KIWI_VALUES = 4_000_000
const MAX_KIWI_DEPTH = 64
const MAX_INFLATED_BYTES = 64 * 1024 * 1024

type KiwiField = { name: string; type: string; array: boolean; value: number }
type KiwiDefinition = { name: string; kind: number; fields: KiwiField[] }
const BUILTINS = ["bool", "byte", "int", "uint", "float", "string", "int64", "uint64"]

export function decodeKiwiSchema(bytes: Uint8Array): KiwiDefinition[] {
  const reader = new Reader(bytes)
  const count = reader.uint()
  const raw: { name: string; kind: number; fields: { name: string; type: number; array: boolean; value: number }[] }[] = []
  for (let at = 0; at < count; at += 1) {
    const name = reader.string()
    const kind = reader.byte()
    const fieldCount = reader.uint()
    const fields = []
    for (let field = 0; field < fieldCount; field += 1) fields.push({ name: reader.string(), type: reader.int(), array: (reader.byte() & 1) === 1, value: reader.uint() })
    raw.push({ name, kind, fields })
  }
  return raw.map((definition) => ({ ...definition, fields: definition.fields.map((field) => ({ ...field, type: field.type < 0 ? (BUILTINS[~field.type] ?? "uint") : (raw[field.type]?.name ?? "uint") })) }))
}

export function decodeKiwi(schema: readonly KiwiDefinition[], bytes: Uint8Array, rootName = "Message"): Record<string, unknown> {
  const byName = new Map(schema.map((definition) => [definition.name, definition]))
  const reader = new Reader(bytes)
  let budget = MAX_KIWI_VALUES
  let depth = 0
  const value = (type: string): unknown => {
    budget -= 1
    if (budget < 0) throw new Error("the Figma data is too large to paste")
    if (type === "bool") return reader.byte() !== 0
    if (type === "byte") return reader.byte()
    if (type === "int") return reader.int()
    if (type === "uint") return reader.uint()
    if (type === "float") return reader.float()
    if (type === "string") return reader.string()
    if (type === "int64" || type === "uint64") return reader.long()
    const definition = byName.get(type)
    if (definition === undefined) throw new Error(`unknown Figma type ${type}`)
    if (definition.kind === 0) {
      const code = reader.uint()
      return definition.fields.find((field) => field.value === code)?.name ?? code
    }
    if (++depth > MAX_KIWI_DEPTH) throw new Error("the Figma data nests too deeply")
    const result: Record<string, unknown> = {}
    const read = (field: KiwiField) => {
      if (!field.array) return value(field.type)
      const length = reader.uint()
      if (length > budget) throw new Error("the Figma data is too large to paste")
      const items: unknown[] = []
      for (let at = 0; at < length; at += 1) items.push(value(field.type))
      return items
    }
    if (definition.kind === 1) for (const field of definition.fields) result[field.name] = read(field)
    else
      for (;;) {
        const tag = reader.uint()
        if (tag === 0) break
        const field = definition.fields.find((candidate) => candidate.value === tag)
        if (field === undefined) throw new Error(`unknown Figma field ${String(tag)} in ${definition.name}`)
        result[field.name] = read(field)
      }
    depth -= 1
    return result
  }
  return value(rootName) as Record<string, unknown>
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) throw new Error("this Figma copy uses zstd compression; use Copy as SVG in Figma or import by link")
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.length
    if (size > MAX_INFLATED_BYTES) {
      await reader.cancel()
      throw new Error("the Figma data is too large to paste")
    }
    parts.push(chunk.value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export async function decodeFigmaBuffer(buffer: Uint8Array): Promise<Record<string, unknown>> {
  const header = new TextDecoder().decode(buffer.subarray(0, 8))
  if (header !== "fig-kiwi") throw new Error("the clipboard does not hold Figma layers")
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const chunks: Uint8Array[] = []
  for (let at = 12; at + 4 <= buffer.length; ) {
    const length = view.getUint32(at, true)
    chunks.push(buffer.subarray(at + 4, at + 4 + length))
    at += 4 + length
  }
  if (chunks.length < 2 || chunks[0] === undefined || chunks[1] === undefined) throw new Error("the Figma data has no layers")
  return decodeKiwi(decodeKiwiSchema(await inflate(chunks[0])), await inflate(chunks[1]))
}

type Guid = { sessionID: number; localID: number }
type KiwiPaint = { type?: string; visible?: boolean; opacity?: number; color?: Rgba; stops?: { color: Rgba; position: number }[]; transform?: { m00: number; m01: number; m10: number; m11: number } }
type KiwiNode = {
  guid?: Guid
  parentIndex?: { guid: Guid; position: string }
  type?: string
  name?: string
  visible?: boolean
  opacity?: number
  size?: { x: number; y: number }
  transform?: { m02: number; m12: number }
  fillPaints?: KiwiPaint[]
  strokePaints?: KiwiPaint[]
  strokeWeight?: number
  cornerRadius?: number
  rectangleTopLeftCornerRadius?: number
  rectangleTopRightCornerRadius?: number
  rectangleBottomRightCornerRadius?: number
  rectangleBottomLeftCornerRadius?: number
  rectangleCornerRadiiIndependent?: boolean
  effects?: { type?: string; visible?: boolean; color?: Rgba; offset?: { x: number; y: number }; radius?: number; spread?: number }[]
  frameMaskDisabled?: boolean
  textData?: { characters?: string }
  fontSize?: number
  fontName?: { family?: string; style?: string }
  lineHeight?: { value: number; units: string }
  letterSpacing?: { value: number; units: string }
  textAlignHorizontal?: string
  stackMode?: string
  stackSpacing?: number
  stackHorizontalPadding?: number
  stackVerticalPadding?: number
  stackPaddingRight?: number
  stackPaddingBottom?: number
  stackPrimaryAlignItems?: string
  stackCounterAlignItems?: string
  stackWrap?: string
  fillGeometry?: { commandsBlob?: number }[]
  strokeGeometry?: { commandsBlob?: number }[]
}

function kiwiPaints(paints: readonly KiwiPaint[] | undefined): FigPaint[] {
  return (paints ?? []).flatMap((paint): FigPaint[] => {
    if (paint.visible === false) return []
    const opacity = paint.opacity ?? 1
    if (paint.type === "SOLID" && paint.color !== undefined) return [{ kind: "solid", color: paint.color, opacity }]
    if ((paint.type === "GRADIENT_LINEAR" || paint.type === "GRADIENT_RADIAL") && paint.stops !== undefined) {
      const matrix = paint.transform
      const angle = matrix === undefined ? 180 : (Math.atan2(matrix.m10, matrix.m00) * 180) / Math.PI + 90
      return [{ kind: paint.type === "GRADIENT_RADIAL" ? "radial" : "linear", stops: paint.stops, angle, opacity }]
    }
    return []
  })
}

export function commandsToD(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts: string[] = []
  const f = (at: number) => String(Math.round(view.getFloat32(at, true) * 100) / 100)
  for (let at = 0; at < bytes.length; ) {
    const command = bytes[at] ?? 0
    at += 1
    if (command === 0) parts.push("Z")
    else if (command === 1 || command === 2) {
      parts.push(`${command === 1 ? "M" : "L"}${f(at)} ${f(at + 4)}`)
      at += 8
    } else if (command === 3) {
      parts.push(`Q${f(at)} ${f(at + 4)} ${f(at + 8)} ${f(at + 12)}`)
      at += 16
    } else if (command === 4) {
      parts.push(`C${f(at)} ${f(at + 4)} ${f(at + 8)} ${f(at + 12)} ${f(at + 16)} ${f(at + 20)}`)
      at += 24
    } else break
  }
  return parts.join(" ")
}

function key(guid: Guid | undefined): string {
  return guid === undefined ? "" : `${String(guid.sessionID)}:${String(guid.localID)}`
}

export function figmaMessageToNodes(message: Record<string, unknown>): DesignNode[] {
  const changes = (message.nodeChanges ?? []) as KiwiNode[]
  const blobs = ((message.blobs ?? []) as { bytes?: number[] | Uint8Array }[]).map((blob) => (blob.bytes === undefined ? new Uint8Array() : Uint8Array.from(blob.bytes)))
  const byKey = new Map<string, { node: KiwiNode; children: KiwiNode[] }>()
  for (const change of changes) byKey.set(key(change.guid), { node: change, children: [] })
  const roots: KiwiNode[] = []
  for (const change of changes) {
    if (change.type === "DOCUMENT" || change.type === "CANVAS") continue
    const parent = byKey.get(key(change.parentIndex?.guid))
    if (parent === undefined || parent.node.type === "DOCUMENT" || parent.node.type === "CANVAS") roots.push(change)
    else parent.children.push(change)
  }
  const order = (a: KiwiNode, b: KiwiNode) => (a.parentIndex?.position ?? "").localeCompare(b.parentIndex?.position ?? "")
  const build = (node: KiwiNode): FigNode => {
    const independent = node.rectangleCornerRadiiIndependent === true
    const geometry = (node.fillGeometry?.length ? node.fillGeometry : (node.strokeGeometry ?? [])).flatMap((item) => {
      const blob = item.commandsBlob === undefined ? undefined : blobs[item.commandsBlob]
      return blob === undefined || blob.length === 0 ? [] : [commandsToD(blob)]
    })
    const lineHeight = node.lineHeight === undefined ? null : node.lineHeight.units === "PIXELS" ? node.lineHeight.value : node.lineHeight.units === "PERCENT" ? ((node.fontSize ?? 16) * node.lineHeight.value) / 100 : (node.fontSize ?? 16) * node.lineHeight.value
    const spacing = node.letterSpacing === undefined ? 0 : node.letterSpacing.units === "PERCENT" ? ((node.fontSize ?? 16) * node.letterSpacing.value) / 100 : node.letterSpacing.value
    const horizontal = node.stackHorizontalPadding ?? 0
    const vertical = node.stackVerticalPadding ?? 0
    return {
      type: node.type ?? "FRAME",
      name: node.name ?? node.type ?? "Layer",
      visible: node.visible !== false,
      x: node.transform?.m02 ?? 0,
      y: node.transform?.m12 ?? 0,
      width: node.size?.x ?? 1,
      height: node.size?.y ?? 1,
      opacity: node.opacity ?? 1,
      fills: kiwiPaints(node.fillPaints),
      strokes: kiwiPaints(node.strokePaints),
      strokeWeight: node.strokeWeight ?? 0,
      radius: node.cornerRadius ?? 0,
      corners: independent ? [node.rectangleTopLeftCornerRadius ?? 0, node.rectangleTopRightCornerRadius ?? 0, node.rectangleBottomRightCornerRadius ?? 0, node.rectangleBottomLeftCornerRadius ?? 0] : null,
      effects: (node.effects ?? []).filter((effect) => effect.visible !== false && (effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW")).map((effect) => ({ inner: effect.type === "INNER_SHADOW", color: effect.color ?? { r: 0, g: 0, b: 0, a: 0.25 }, x: effect.offset?.x ?? 0, y: effect.offset?.y ?? 0, radius: effect.radius ?? 0, spread: effect.spread ?? 0 })),
      clip: node.frameMaskDisabled !== true && node.type === "FRAME",
      text: node.type === "TEXT" ? { characters: node.textData?.characters ?? "", fontSize: node.fontSize ?? 16, fontFamily: node.fontName?.family ?? "Inter", fontWeight: weightOf(node.fontName?.style ?? "Regular"), lineHeightPx: lineHeight, letterSpacing: spacing, align: TEXT_ALIGN[node.textAlignHorizontal ?? "LEFT"] ?? "left" } : null,
      layout:
        node.stackMode === "HORIZONTAL" || node.stackMode === "VERTICAL"
          ? { direction: node.stackMode === "HORIZONTAL" ? "row" : "column", gap: node.stackSpacing ?? 0, padding: [vertical, node.stackPaddingRight ?? horizontal, node.stackPaddingBottom ?? vertical, horizontal], align: ALIGN[node.stackCounterAlignItems ?? "MIN"] ?? "start", justify: JUSTIFY[node.stackPrimaryAlignItems ?? "MIN"] ?? "start", wrap: node.stackWrap === "WRAP" }
          : null,
      paths: VECTORS.has(node.type ?? "") ? geometry : [],
      children: (byKey.get(key(node.guid))?.children ?? []).sort(order).map(build),
    }
  }
  if (roots.length === 0) throw new Error("the Figma copy has no layers")
  return figToNodes(roots.sort(order).map(build))
}

function attrs(source: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of source.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[match[1] ?? ""] = match[3] ?? match[4] ?? ""
  return out
}

function styleAttr(value: Record<string, string>): Record<string, string> {
  const out = { ...value }
  for (const part of (value.style ?? "").split(";")) {
    const [name, setting] = part.split(":")
    if (name !== undefined && setting !== undefined) out[name.trim()] = setting.trim()
  }
  return out
}

function svgPaint(value: string | undefined, opacity: string | undefined): string | null {
  if (value === undefined || value === "none" || value.startsWith("url(")) return null
  const alpha = Number(opacity ?? "1")
  if (alpha >= 1 || !/^#[0-9a-f]{6}$/i.test(value)) return value
  return value + hex(alpha)
}

export function svgToNodes(markup: string): DesignNode[] {
  const svg = /<svg\b([^>]*)>/i.exec(markup)
  if (svg === null) throw new Error("that is not SVG markup")
  const root = attrs(svg[1] ?? "")
  const viewBox = (root.viewBox ?? "").split(/[\s,]+/).map(Number)
  const width = Number.parseFloat(root.width ?? "") || viewBox[2] || 400
  const height = Number.parseFloat(root.height ?? "") || viewBox[3] || 300
  const frame: DesignNode = { id: newNodeId(), parent: null, name: root.id ?? "Pasted SVG", kind: "frame", x: 0, y: 0, width, height, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: { breakpoint: "custom", clip: true }, layout: null, text: null, code: null, component: null, asset: null }
  const out: DesignNode[] = [frame]
  const stack: string[] = [frame.id]
  const body = markup.slice(svg.index + svg[0].length).replace(/<!--[\s\S]*?-->/g, "").replace(/<(defs|clipPath|mask|style|title|desc|metadata|filter|linearGradient|radialGradient)\b[\s\S]*?<\/\1>/gi, "")
  const make = (name: string, kind: DesignNode["kind"], x: number, y: number, w: number, h: number): DesignNode => ({ ...frame, id: newNodeId(), parent: stack.at(-1) ?? frame.id, name, kind, x, y, width: Math.max(1, w), height: Math.max(1, h), frame: null, style: { fill: null, stroke: null, radius: 0, opacity: 1 } })
  const pattern = /<(\/?)([a-zA-Z]+)\b([^>]*?)(\/?)>/g
  for (let match = pattern.exec(body); match !== null; match = pattern.exec(body)) {
    if (out.length >= MAX_NODES) break
    const closing = match[1] === "/"
    const tag = (match[2] ?? "").toLowerCase()
    const values = styleAttr(attrs(match[3] ?? ""))
    if (tag === "g" || tag === "svg") {
      if (closing) {
        if (stack.length > 1) stack.pop()
        continue
      }
      if (match[4] === "/") continue
      const group = make(values["data-name"] ?? values.id ?? "Group", "group", 0, 0, width, height)
      if (values.opacity !== undefined) group.style.opacity = Number(values.opacity)
      out.push(group)
      stack.push(group.id)
      continue
    }
    if (closing) continue
    const number = (name: string) => Number.parseFloat(values[name] ?? "0") || 0
    const fill = svgPaint(values.fill ?? (tag === "line" || tag === "polyline" ? "none" : "#000000"), values["fill-opacity"])
    const stroke = values.stroke === undefined || values.stroke === "none" ? null : { color: values.stroke, width: number("stroke-width") || 1 }
    const name = values["data-name"] ?? values.id
    if (tag === "rect") {
      const node = make(name ?? "Rectangle", "rect", number("x"), number("y"), number("width"), number("height"))
      node.style = { fill, stroke, radius: number("rx"), opacity: values.opacity === undefined ? 1 : Number(values.opacity) }
      out.push(node)
    } else if (tag === "circle" || tag === "ellipse") {
      const rx = tag === "circle" ? number("r") : number("rx")
      const ry = tag === "circle" ? number("r") : number("ry")
      const node = make(name ?? "Ellipse", "ellipse", number("cx") - rx, number("cy") - ry, rx * 2, ry * 2)
      node.style = { fill, stroke, radius: 0, opacity: 1 }
      out.push(node)
    } else if (tag === "text") {
      const end = match[4] === "/" ? -1 : body.indexOf("</text>", pattern.lastIndex)
      const inner = end < 0 ? "" : body.slice(pattern.lastIndex, end)
      if (end >= 0) pattern.lastIndex = end + "</text>".length
      const content = inner.replace(/<\/tspan>/g, " ").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim()
      const size = number("font-size") || 16
      const tspan = /<tspan\b([^>]*)>/.exec(inner)
      const position = tspan === null ? values : { ...values, ...attrs(tspan[1] ?? "") }
      const x = Number.parseFloat(position.x ?? "0") || 0
      const y = (Number.parseFloat(position.y ?? "0") || 0) - size * 0.8
      const node = make(name ?? content.slice(0, 40), "text", x, y, Math.ceil(content.length * size * 0.56), Math.ceil(size * 1.3))
      node.style = { fill: fill ?? "#000000", stroke: null, radius: 0, opacity: 1 }
      node.text = { content, fontSize: size, fontWeight: Number(values["font-weight"] ?? "400") || 400, lineHeight: 1.3, align: "left", ...(values["font-family"] === undefined ? {} : { fontFamily: fontStack(values["font-family"]) }) }
      out.push(node)
    } else if (["path", "polygon", "polyline", "line"].includes(tag)) {
      const element = match[0].replace(/^<(\w+)/, "<$1")
      const normalized = normalizePaths(svgToPaths(`<svg>${element}</svg>`))
      if (normalized === null) continue
      const node = make(name ?? "Vector", "vector", normalized.bounds.x, normalized.bounds.y, normalized.bounds.width, normalized.bounds.height)
      node.vector = { viewBox: { width: Math.max(1, normalized.bounds.width), height: Math.max(1, normalized.bounds.height) }, paths: normalized.paths, fillRule: values["fill-rule"] === "evenodd" ? "evenodd" : "nonzero", strokeLinecap: "round", strokeLinejoin: "round" }
      node.style = { fill, stroke, radius: 0, opacity: 1 }
      out.push(node)
    }
  }
  return out
}
