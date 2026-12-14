import { BINDABLE, type DesignNode, type MotionSpec, type ShaderProps, type Style, type TextProps, type VectorProps } from "./types"

export const MAX_SHADER = 16_384
export const MAX_VECTOR_PATHS = 64
export const MAX_VECTOR_POINTS = 4000
const MAX_COORDINATE = 1_000_000
const MAX_SIZE = 100_000
const MAX_CODE = 262_144
const ID = /^[A-Za-z0-9_-]{1,64}$/
const TOKEN = /^[a-z0-9][a-z0-9-]{0,47}$/
const UNIFORM = /^[a-z][a-z0-9_]{0,31}$/
const CONTAINERS = new Set(["frame", "group"])

function chars(value: string): number {
  return Array.from(value).length
}

function inRange(value: unknown, low: number, high: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= low && value <= high
}

function safeCss(value: string, max: number, extra = ""): boolean {
  const lower = value.toLowerCase()
  return value.trim() !== "" && value.length <= max && !lower.includes("url(") && !lower.includes("expression") && Array.from(value, (char) => /[A-Za-z0-9]/.test(char) || "#(),.% -_/".includes(char) || extra.includes(char)).every(Boolean)
}

export function isColor(color: string): boolean {
  return color !== "" && safeCss(color, 64)
}

export function isPaint(paint: string): boolean {
  const lower = paint.toLowerCase()
  return isColor(paint) || ((lower.startsWith("linear-gradient(") || lower.startsWith("radial-gradient(")) && safeCss(paint, 512))
}

export function isTokenName(name: string): boolean {
  return TOKEN.test(name)
}

export function isFontFamily(family: string): boolean {
  return safeCss(family, 128, "\"' ")
}

function check(ok: boolean, message: string) {
  if (!ok) throw new Error(message)
}

function style(value: Style) {
  check(value.fill === null || isPaint(value.fill), "fills are CSS colors, var(--token) or a linear or radial gradient of at most 512 characters")
  for (const color of [value.stroke?.color, ...(value.shadows ?? []).map((shadow) => shadow.color)]) if (color !== undefined) check(isColor(color), "colors are CSS colors or var(--token) of at most 64 characters")
  check(value.stroke === null || inRange(value.stroke.width, 0, 100), "stroke width must be between 0 and 100")
  check(inRange(value.radius, 0, 10_000), "radius must be between 0 and 10000")
  check(inRange(value.opacity, 0, 1), "opacity must be between 0 and 1")
  check((value.corners ?? []).every((corner) => inRange(corner, 0, 10_000)), "corner radii must be between 0 and 10000")
  const shadows = value.shadows ?? []
  check(shadows.length <= 8 && shadows.every((shadow) => inRange(shadow.x, -1000, 1000) && inRange(shadow.y, -1000, 1000) && inRange(shadow.blur, 0, 1000) && inRange(shadow.spread, -1000, 1000)), "at most 8 shadows with offsets and spread within 1000 and blur 0 to 1000")
  check([value.blur, value.backdropBlur].every((blur) => blur === null || blur === undefined || inRange(blur, 0, 250)), "blur and backdrop blur must be between 0 and 250")
}

function text(value: TextProps) {
  check(chars(value.content) <= 20_000, "text is longer than 20000 characters")
  const unit = value.lineHeightUnit ?? ""
  const [low, high] = unit === "px" ? [1, 2000] : unit === "%" ? [50, 500] : [0.5, 5]
  check(inRange(value.fontSize, 0.1, 1000) && inRange(value.fontWeight, 100, 1000) && inRange(value.lineHeight, low, high), "font size 0.1 to 1000, weight 100 to 1000, line height 0.5 to 5 (unitless or em), 1 to 2000 px or 50 to 500 %")
  check(value.letterSpacing === null || value.letterSpacing === undefined || inRange(value.letterSpacing, -100, 100), "letter spacing must be between -100 and 100")
  check(value.fontFamily === null || value.fontFamily === undefined || isFontFamily(value.fontFamily), "font family is a CSS font list or var(--token) of at most 128 characters")
}

function shader(value: ShaderProps) {
  check([value.refract, value.depth, value.chroma, value.frost].every((amount) => inRange(amount, 0, 100)) && inRange(value.opacity, 0, 1) && inRange(value.speed, 0, 10), "shader refract, depth, chroma and frost are 0 to 100, opacity 0 to 1, speed 0 to 10")
  check(isColor(value.tint), "shader tint must be a CSS color")
  check(new TextEncoder().encode(value.fragmentSource ?? "").length <= MAX_SHADER, "shader source is larger than 16384 bytes")
  const uniforms = Object.entries(value.uniforms ?? {}).filter(([, amount]) => amount !== null)
  check(uniforms.length <= 16 && uniforms.every(([name, amount]) => UNIFORM.test(name) && inRange(amount, -10_000, 10_000)), "at most 16 shader uniforms named like speed or warp_2 with values within 10000")
}

function vector(value: VectorProps) {
  check(inRange(value.viewBox.width, 0, MAX_SIZE) && inRange(value.viewBox.height, 0, MAX_SIZE), "vector viewBox must be between 0 and 100000")
  check(value.paths.length <= MAX_VECTOR_PATHS && value.paths.reduce((sum, path) => sum + path.points.length, 0) <= MAX_VECTOR_POINTS, `a vector holds at most ${String(MAX_VECTOR_PATHS)} paths and ${String(MAX_VECTOR_POINTS)} points`)
  const ids = new Set<string>()
  for (const path of value.paths) {
    check(ID.test(path.id) && !ids.has(path.id), "vector path ids are unique, 1 to 64 letters, digits, - or _")
    ids.add(path.id)
    const coordinates = path.points.flatMap((point) => [point.x, point.y, point.inHandle?.x, point.inHandle?.y, point.outHandle?.x, point.outHandle?.y]).filter((coordinate) => coordinate !== undefined)
    check(coordinates.every((coordinate) => inRange(coordinate, -MAX_COORDINATE, MAX_COORDINATE)), "vector points must be finite and within 1000000")
  }
  check((value.strokeDasharray ?? "").length <= 64 && /^[0-9., ]*$/.test(value.strokeDasharray ?? "") && (value.strokeDashoffset === null || value.strokeDashoffset === undefined || inRange(value.strokeDashoffset, -MAX_SIZE, MAX_SIZE)), "stroke dash array is numbers separated by spaces or commas, offset within 100000")
}

function motion(value: MotionSpec, kind: DesignNode["kind"]) {
  check(chars(value.name) <= 64 && inRange(value.durationMs, 50, 10_000) && inRange(value.delayMs, 0, 5000) && Number.isInteger(value.iterations) && inRange(value.iterations, 0, 100) && inRange(value.overshoot, 0, 100), "motion name at most 64 characters, duration 50 to 10000 ms, delay 0 to 5000 ms, iterations 0 to 100, overshoot 0 to 100")
  const bezier = value.cubicBezier
  check(bezier === null || bezier === undefined || (inRange(bezier[0], 0, 1) && inRange(bezier[2], 0, 1) && inRange(bezier[1], -5, 5) && inRange(bezier[3], -5, 5)), "cubic bezier x values are 0 to 1 and y values -5 to 5")
  const ranges = [
    [value.opacity, 0, 1],
    [value.scale, 0, 10],
    [value.translateX, -10_000, 10_000],
    [value.translateY, -10_000, 10_000],
    [value.rotate, -3600, 3600],
    [value.svgDraw, 0, 1],
    [value.blur, 0, 100],
  ] as const
  check(ranges.every(([pair, low, high]) => pair === null || pair === undefined || pair.every((amount) => inRange(amount, low, high))), "motion opacity 0 to 1, scale 0 to 10, translate within 10000, rotate within 3600, svgDraw 0 to 1, blur 0 to 100")
  check(value.svgDraw === null || value.svgDraw === undefined || kind === "vector", "svgDraw animates vector nodes only")
}

export function nodeProblem(node: DesignNode): string | null {
  try {
    check(ID.test(node.id), `node id ${node.id} must be 1 to 64 letters, digits, - or _`)
    check(chars(node.name) <= 128, "the name is longer than 128 characters")
    check(inRange(node.x, -MAX_COORDINATE, MAX_COORDINATE) && inRange(node.y, -MAX_COORDINATE, MAX_COORDINATE), "x and y must be finite and within 1000000")
    check(inRange(node.width, 0, MAX_SIZE) && inRange(node.height, 0, MAX_SIZE), "width and height must be between 0 and 100000")
    style(node.style)
    check((node.frame !== null) === (node.kind === "frame"), "frame settings belong to frame nodes only")
    check(node.layout === null || CONTAINERS.has(node.kind), "auto layout belongs to frames and groups only")
    check((node.text !== null) === (node.kind === "text"), "text nodes need text settings, others none")
    check((node.code !== null) === (node.kind === "code"), "code nodes need code settings, others none")
    check((node.component !== null) === (node.kind === "instance"), "instance nodes need a component, others none")
    check((node.asset !== null) === (node.kind === "image"), "image nodes need an asset, others none")
    check((node.vector !== null && node.vector !== undefined) === (node.kind === "vector"), "vector nodes need vector paths, others none")
    const layout = node.layout
    if (layout !== null) {
      check([layout.gap, ...layout.padding, layout.rowGap, layout.columnGap].every((gap) => gap === null || gap === undefined || inRange(gap, 0, 10_000)), "gap and padding must be between 0 and 10000")
      check([layout.columns, layout.rows].every((track) => track === null || track === undefined || safeCss(track, 128)), "grid columns and rows are a count or a CSS track list of at most 128 characters")
      const count = Number(layout.columns?.trim())
      check(layout.mode !== "masonry" || layout.columns === null || layout.columns === undefined || (/^\d+$/.test(layout.columns.trim()) && count >= 2 && count <= 12), "masonry columns must be a count from 2 to 12")
    }
    if (node.gridItem !== null && node.gridItem !== undefined) check([node.gridItem.colSpan, node.gridItem.rowSpan].every((span) => Number.isInteger(span) && span >= 1 && span <= 24), "grid spans must be between 1 and 24")
    const bindings = Object.entries(node.bindings ?? {}).filter(([, token]) => token !== null)
    check(bindings.every(([key, token]) => (BINDABLE as readonly string[]).includes(key) && typeof token === "string" && TOKEN.test(token)), "bindings map gap, rowGap, columnGap, padding, radius, fontSize, lineHeight, letterSpacing, fontFamily or shadow to a token name")
    if (node.text !== null) text(node.text)
    if (node.code !== null) check(new TextEncoder().encode(node.code.source).length <= MAX_CODE, "code is larger than 262144 bytes")
    if (node.shader !== null && node.shader !== undefined) shader(node.shader)
    if (node.vector !== null && node.vector !== undefined) vector(node.vector)
    if (node.motion !== null && node.motion !== undefined) motion(node.motion, node.kind)
    return null
  } catch (error) {
    return `node ${node.id}: ${error instanceof Error ? error.message : String(error)}`
  }
}
