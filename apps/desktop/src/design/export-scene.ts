import { createElement } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"

import type { PlaceId } from "@/lib/ipc"

import { parseGradient, type Gradient } from "./gradient"
import { getAsset } from "./ipc"
import { NodeView } from "./node-view"
import { sanitizeSvg, svgDataUrl } from "./svg-inline"
import { tokenStyle } from "./tokens"
import { childrenOf, type PageIndex } from "./tree"
import type { CanvasTheme, DesignNode, DesignTokens } from "./types"
import { pathsToD } from "./vector-math"

export type Paint = { kind: "solid"; color: string } | { kind: "gradient"; gradient: Gradient }
export type SceneShadow = { x: number; y: number; blur: number; spread: number; color: string; inset: boolean }
export type SceneText = { lines: { text: string; x: number; y: number; width: number }[]; family: string; size: number; weight: number; style: string; paint: Paint; letterSpacing: number; decoration: string }
export type SceneVector = { d: string; viewBox: { width: number; height: number }; fill: Paint | null; stroke: string | null; strokeWidth: number; fillRule: string; linecap: string; linejoin: string; dash: string | null }
export type SceneNode = {
  id: string
  name: string
  kind: string
  x: number
  y: number
  width: number
  height: number
  radii: [number, number, number, number]
  fill: Paint | null
  stroke: { color: string; width: number; dash: number[] } | null
  shadows: SceneShadow[]
  opacity: number
  blur: number
  clip: boolean
  text: SceneText | null
  image: string | null
  vector: SceneVector | null
  line: { color: string; width: number } | null
  layout: DesignNode["layout"]
  children: SceneNode[]
}
export type Scene = { width: number; height: number; nodes: SceneNode[] }

export type SceneInput = { nodes: readonly DesignNode[]; index: PageIndex; roots: readonly DesignNode[]; tokens: DesignTokens; theme: CanvasTheme; place: PlaceId | null; project: number | null; page: number; liveCanvas?: ParentNode | null }

const TRANSPARENT = new Set(["transparent", "rgba(0, 0, 0, 0)", "none", ""])

function splitTop(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < value.length; at += 1) {
    if (value[at] === "(") depth += 1
    else if (value[at] === ")") depth -= 1
    else if (value[at] === "," && depth === 0) {
      parts.push(value.slice(start, at).trim())
      start = at + 1
    }
  }
  parts.push(value.slice(start).trim())
  return parts.filter((part) => part !== "" && part !== "none")
}

export function parseShadows(value: string): SceneShadow[] {
  return splitTop(value).flatMap((layer) => {
    const color = /(rgba?\([^)]*\)|color\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)|#[0-9a-f]{3,8})/i.exec(layer)?.[0] ?? "rgb(0, 0, 0)"
    const rest = layer.replace(color, "")
    const numbers = (rest.match(/-?\d*\.?\d+px|\b0\b/g) ?? []).map((part) => Number.parseFloat(part))
    if (numbers.length < 2) return []
    return [{ x: numbers[0] ?? 0, y: numbers[1] ?? 0, blur: numbers[2] ?? 0, spread: numbers[3] ?? 0, color, inset: /\binset\b/.test(rest) }]
  })
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function assetUrl(place: PlaceId | null, project: number | null, asset: number | null, cache: Map<number, Promise<string | null>>): Promise<string | null> {
  if (place === null || project === null || asset === null) return null
  const existing = cache.get(asset)
  if (existing !== undefined) return existing
  const loaded = getAsset(place, project, asset)
    .then((data) => `data:${data.asset.mime};base64,${data.bytes}`)
    .catch(() => null)
  cache.set(asset, loaded)
  return loaded
}

function canvasFont(style: CSSStyleDeclaration): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
}

let probeContext: CanvasRenderingContext2D | null = null

function metrics(font: string): { ascent: number; descent: number } {
  probeContext ??= document.createElement("canvas").getContext("2d")
  if (probeContext === null) return { ascent: 0.8, descent: 0.2 }
  probeContext.font = font
  const measured = probeContext.measureText("Hg")
  return { ascent: measured.fontBoundingBoxAscent || measured.actualBoundingBoxAscent, descent: measured.fontBoundingBoxDescent || measured.actualBoundingBoxDescent }
}

function transformText(text: string, transform: string): string {
  if (transform === "uppercase") return text.toUpperCase()
  if (transform === "lowercase") return text.toLowerCase()
  if (transform === "capitalize") return text.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())
  return text
}

function textLines(element: HTMLElement, origin: DOMRect, style: CSSStyleDeclaration): SceneText["lines"] {
  const rows = new Map<number, { text: string; left: number; right: number; top: number; height: number }>()
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const { ascent, descent } = metrics(canvasFont(style))
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    const value = current.textContent ?? ""
    for (let at = 0; at < value.length; at += 1) {
      const char = value[at] ?? ""
      if (char === "\n") continue
      range.setStart(current, at)
      range.setEnd(current, at + 1)
      const rect = range.getClientRects()[0]
      if (rect === undefined) continue
      const key = Math.round(rect.top)
      const row = [...rows.keys()].find((top) => Math.abs(top - key) <= 2)
      const entry = row === undefined ? undefined : rows.get(row)
      if (entry === undefined) rows.set(key, { text: char, left: rect.left, right: rect.right, top: rect.top, height: rect.height })
      else {
        entry.text += char
        entry.left = Math.min(entry.left, rect.left)
        entry.right = Math.max(entry.right, rect.right)
      }
    }
  }
  return [...rows.values()]
    .sort((a, b) => a.top - b.top)
    .map((row) => {
      const content = (row.height - ascent - descent) / 2
      return { text: transformText(row.text.replace(/\s+$/, ""), style.textTransform), x: row.left - origin.left, y: row.top - origin.top + content + ascent, width: row.right - row.left }
    })
    .filter((line) => line.text !== "")
}

function paintOf(color: string, image: string): Paint | null {
  const gradient = parseGradient(splitTop(image)[0] ?? "")
  if (gradient !== null) return { kind: "gradient", gradient }
  return TRANSPARENT.has(color) ? null : { kind: "solid", color }
}

function radiusOf(style: CSSStyleDeclaration, width: number, height: number): [number, number, number, number] {
  const max = Math.min(width, height) / 2
  const read = (value: string) => Math.min(max, Number.parseFloat(value) || 0)
  return [read(style.borderTopLeftRadius), read(style.borderTopRightRadius), read(style.borderBottomRightRadius), read(style.borderBottomLeftRadius)]
}

function resolveColor(probe: HTMLElement, value: string | null | undefined): string | null {
  if (value == null || value === "") return null
  probe.style.color = ""
  probe.style.color = value
  return getComputedStyle(probe).color
}

function resolvePaint(probe: HTMLElement, value: string | null): Paint | null {
  const gradient = parseGradient(value)
  if (gradient !== null) return { kind: "gradient", gradient: { ...gradient, stops: gradient.stops.map((stop) => ({ ...stop, color: resolveColor(probe, stop.color) ?? stop.color })) } }
  const color = resolveColor(probe, value)
  return color === null || TRANSPARENT.has(color) ? null : { kind: "solid", color }
}

function snapshot(live: ParentNode | null | undefined, page: number, id: string): string | null {
  const canvas = live?.querySelector<HTMLCanvasElement>(`[data-page-id="${String(page)}"] [data-node-id="${id}"] canvas`)
  if (canvas == null || canvas.width === 0) return null
  try {
    return canvas.toDataURL("image/png")
  } catch {
    return null
  }
}

async function collect(element: HTMLElement, origin: DOMRect, input: SceneInput, probe: HTMLElement, assets: Map<number, Promise<string | null>>): Promise<SceneNode | null> {
  const kind = element.dataset.kind ?? "group"
  const id = element.dataset.nodeId ?? ""
  const node = input.index.byId.get(id)
  const style = getComputedStyle(element)
  if (style.display === "none") return null
  const rect = element.getBoundingClientRect()
  const shadows = parseShadows(style.boxShadow)
  const ring = shadows.findIndex((shadow) => shadow.inset && shadow.x === 0 && shadow.y === 0 && shadow.blur === 0 && shadow.spread > 0)
  const ringShadow = ring >= 0 ? shadows.splice(ring, 1)[0] : undefined
  const dashed = node?.style.stroke?.style === "dashed" || node?.style.stroke?.style === "dotted"
  const strokeWidth = node?.style.stroke?.width ?? ringShadow?.spread ?? 0
  const stroke = ringShadow !== undefined ? { color: ringShadow.color, width: ringShadow.spread, dash: [] } : dashed && node.style.stroke != null ? { color: resolveColor(probe, node.style.stroke.color) ?? node.style.stroke.color, width: strokeWidth, dash: node.style.stroke.style === "dashed" ? [strokeWidth * 3, strokeWidth * 2] : [0, strokeWidth * 2] } : null
  const blur = Number.parseFloat(/blur\(([\d.]+)px\)/.exec(style.filter)?.[1] ?? "0")
  const scene: SceneNode = {
    id,
    name: node?.name ?? kind,
    kind,
    x: rect.left - origin.left,
    y: rect.top - origin.top,
    width: rect.width,
    height: rect.height,
    radii: radiusOf(style, rect.width, rect.height),
    fill: kind === "text" || kind === "line" || kind === "vector" ? null : paintOf(style.backgroundColor, style.backgroundImage),
    stroke: kind === "line" || kind === "vector" ? null : stroke,
    shadows,
    opacity: Number.parseFloat(style.opacity) || (style.opacity === "0" ? 0 : 1),
    blur,
    clip: style.overflow === "hidden" || style.overflow === "clip",
    text: null,
    image: null,
    vector: null,
    line: null,
    layout: node?.layout ?? null,
    children: [],
  }
  if (kind === "text") {
    const gradient = parseGradient(splitTop(style.backgroundImage)[0] ?? "")
    scene.text = {
      lines: textLines(element, rect, style),
      family: style.fontFamily,
      size: Number.parseFloat(style.fontSize),
      weight: Number.parseInt(style.fontWeight, 10) || 400,
      style: style.fontStyle,
      paint: gradient === null ? { kind: "solid", color: style.color } : { kind: "gradient", gradient },
      letterSpacing: Number.parseFloat(style.letterSpacing) || 0,
      decoration: style.textDecorationLine,
    }
  }
  if (kind === "image" && node !== undefined) scene.image = await assetUrl(input.place, input.project, node.asset, assets)
  if (kind === "code" && node?.code != null) {
    const markup = sanitizeSvg(node.code.source, `x${node.id.replace(/[^A-Za-z0-9_-]/g, "")}`)
    if (markup !== null) scene.image = svgDataUrl(markup, node.width, node.height)
  }
  if (node?.shader?.enabled === true) {
    const shot = snapshot(input.liveCanvas, input.page, node.id)
    if (shot !== null) scene.image = shot
    else {
      const fallback = element.querySelector<HTMLElement>("[data-shader-fallback]")
      if (fallback !== null) scene.fill ??= paintOf("transparent", getComputedStyle(fallback).backgroundImage)
    }
  }
  if (kind === "vector" && node?.vector != null) {
    const vector = node.vector
    const strokeColor = node.style.stroke === null ? null : resolveColor(probe, node.style.stroke.color)
    scene.vector = { d: pathsToD(vector.paths), viewBox: vector.viewBox, fill: resolvePaint(probe, node.style.fill), stroke: strokeColor, strokeWidth: node.style.stroke?.width ?? 0, fillRule: vector.fillRule, linecap: vector.strokeLinecap, linejoin: vector.strokeLinejoin, dash: vector.strokeDasharray ?? null }
  }
  if (kind === "line" && node !== undefined) scene.line = { color: resolveColor(probe, node.style.stroke?.color ?? node.style.fill ?? "currentColor") ?? "#000", width: node.style.stroke?.width ?? 2 }
  for (const child of element.children) {
    if (!(child instanceof HTMLElement) || child.dataset.kind === undefined) continue
    const collected = await collect(child, origin, input, probe, assets)
    if (collected !== null) scene.children.push(collected)
  }
  return scene
}

export async function buildScene(input: SceneInput): Promise<Scene> {
  const roots = input.roots.filter((node) => node.visible)
  if (roots.length === 0) throw new Error("select at least one visible layer to export")
  const minX = Math.min(...roots.map((node) => node.x))
  const minY = Math.min(...roots.map((node) => node.y))
  const width = Math.max(...roots.map((node) => node.x + node.width)) - minX
  const height = Math.max(...roots.map((node) => node.y + node.height)) - minY
  const host = document.createElement("div")
  host.setAttribute("aria-hidden", "true")
  host.dataset.designExport = ""
  host.className = input.theme === "dark" ? "dark" : ""
  Object.assign(host.style, { position: "fixed", left: "-100000px", top: "0px", width: `${String(width)}px`, height: `${String(height)}px`, pointerEvents: "none", contain: "layout paint" })
  for (const [name, value] of Object.entries(tokenStyle(input.tokens))) host.style.setProperty(name, String(value))
  const probe = document.createElement("span")
  host.appendChild(probe)
  const mount = document.createElement("div")
  mount.style.position = "absolute"
  mount.style.inset = "0"
  host.appendChild(mount)
  document.body.appendChild(host)
  const root = createRoot(mount)
  try {
    flushSync(() => {
      root.render(roots.map((node) => createElement(NodeView, { key: node.id, index: input.index, live: false, node: { ...node, x: node.x - minX, y: node.y - minY }, page: input.page, slot: null })))
    })
    await document.fonts.ready
    await wait(0)
    const origin = mount.getBoundingClientRect()
    const assets = new Map<number, Promise<string | null>>()
    const nodes: SceneNode[] = []
    for (const element of mount.children) {
      if (!(element instanceof HTMLElement)) continue
      const collected = await collect(element, origin, input, probe, assets)
      if (collected !== null) nodes.push(collected)
    }
    return { width, height, nodes }
  } finally {
    root.unmount()
    host.remove()
  }
}

export function gradientLine(angle: number, x: number, y: number, width: number, height: number): { x1: number; y1: number; x2: number; y2: number } {
  const radians = (angle * Math.PI) / 180
  const dx = Math.sin(radians)
  const dy = -Math.cos(radians)
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2
  const cx = x + width / 2
  const cy = y + height / 2
  return { x1: cx - dx * half, y1: cy - dy * half, x2: cx + dx * half, y2: cy + dy * half }
}

export function radialRadius(width: number, height: number): number {
  return Math.hypot(width, height) / 2
}

export function exportRoots(index: PageIndex, selection: readonly string[]): DesignNode[] {
  const selected = selection.map((id) => index.byId.get(id)).filter((node): node is DesignNode => node !== undefined)
  const chosen = selected.length > 0 ? selected.filter((node) => !selected.some((other) => other !== node && isAncestor(index, other.id, node))) : childrenOf(index, null)
  return chosen.map((node) => ({ ...node, ...absolutePosition(index, node) }))
}

function isAncestor(index: PageIndex, ancestor: string, node: DesignNode): boolean {
  for (let parent = node.parent; parent !== null; parent = index.byId.get(parent)?.parent ?? null) if (parent === ancestor) return true
  return false
}

function absolutePosition(index: PageIndex, node: DesignNode): { x: number; y: number } {
  let x = node.x
  let y = node.y
  for (let parent = node.parent === null ? undefined : index.byId.get(node.parent); parent !== undefined; parent = parent.parent === null ? undefined : index.byId.get(parent.parent)) {
    x += parent.x
    y += parent.y
  }
  return { x, y }
}
