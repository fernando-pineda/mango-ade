import type { Point, PointType, VectorPath, VectorPoint, VectorProps } from "./types"

export type Cubic = [Point, Point, Point, Point]
export type Bounds = { x: number; y: number; width: number; height: number }
export type Matrix = [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function round(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

function same(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6
}

export function segments(path: VectorPath): Cubic[] {
  const list: Cubic[] = []
  const count = path.points.length
  const last = path.closed ? count : count - 1
  for (let at = 0; at < last; at += 1) {
    const from = path.points[at] as VectorPoint
    const to = path.points[(at + 1) % count] as VectorPoint
    list.push([from, from.outHandle ?? from, to.inHandle ?? to, to])
  }
  return list
}

function curved(from: VectorPoint, to: VectorPoint): boolean {
  return (from.outHandle != null && !same(from.outHandle, from)) || (to.inHandle != null && !same(to.inHandle, to))
}

export function pathToD(path: VectorPath): string {
  const first = path.points[0]
  if (first === undefined) return ""
  const parts = ["M" + round(first.x) + " " + round(first.y)]
  const count = path.points.length
  const last = path.closed ? count : count - 1
  for (let at = 0; at < last; at += 1) {
    const from = path.points[at] as VectorPoint
    const to = path.points[(at + 1) % count] as VectorPoint
    if (curved(from, to)) {
      const c1 = from.outHandle ?? from
      const c2 = to.inHandle ?? to
      parts.push("C" + [c1.x, c1.y, c2.x, c2.y, to.x, to.y].map(round).join(" "))
    } else if (!(path.closed && at === count - 1)) {
      parts.push("L" + round(to.x) + " " + round(to.y))
    }
  }
  if (path.closed) parts.push("Z")
  return parts.join(" ")
}

export function pathsToD(paths: readonly VectorPath[]): string {
  return paths.map(pathToD).filter((d) => d !== "").join(" ")
}

const COMMAND = /[MmLlHhVvCcSsQqTtAaZz]/
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/

function tokenize(d: string): (string | number)[] {
  const tokens: (string | number)[] = []
  let at = 0
  let arc = false
  let count = 0
  while (at < d.length) {
    const char = d[at] as string
    if (COMMAND.test(char)) {
      tokens.push(char)
      arc = char === "A" || char === "a"
      count = 0
      at += 1
      continue
    }
    if (/[\s,]/.test(char)) {
      at += 1
      continue
    }
    if (arc && (count % 7 === 3 || count % 7 === 4)) {
      if (char !== "0" && char !== "1") throw new Error("arc flags must be 0 or 1")
      tokens.push(Number(char))
      count += 1
      at += 1
      continue
    }
    count += 1
    const match = NUMBER.exec(d.slice(at))
    if (match === null) throw new Error("unexpected " + JSON.stringify(char) + " in path data")
    tokens.push(Number(match[0]))
    at += match[0].length
  }
  return tokens
}

function arcToCubics(from: Point, rx: number, ry: number, angle: number, large: boolean, sweep: boolean, to: Point): Cubic[] {
  if (same(from, to)) return []
  if (rx === 0 || ry === 0) return [[from, from, to, to]]
  const phi = (angle * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (from.x - to.x) / 2
  const dy = (from.y - to.y) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  let rxa = Math.abs(rx)
  let rya = Math.abs(ry)
  const lambda = (x1 * x1) / (rxa * rxa) + (y1 * y1) / (rya * rya)
  if (lambda > 1) {
    rxa *= Math.sqrt(lambda)
    rya *= Math.sqrt(lambda)
  }
  const numerator = rxa * rxa * rya * rya - rxa * rxa * y1 * y1 - rya * rya * x1 * x1
  const denominator = rxa * rxa * y1 * y1 + rya * rya * x1 * x1
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator))
  const cx1 = (factor * rxa * y1) / rya
  const cy1 = (-factor * rya * x1) / rxa
  const cx = cos * cx1 - sin * cy1 + (from.x + to.x) / 2
  const cy = sin * cx1 + cos * cy1 + (from.y + to.y) / 2
  const vectorAngle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const start = vectorAngle(1, 0, (x1 - cx1) / rxa, (y1 - cy1) / rya)
  let delta = vectorAngle((x1 - cx1) / rxa, (y1 - cy1) / rya, (-x1 - cx1) / rxa, (-y1 - cy1) / rya)
  if (!sweep && delta > 0) delta -= 2 * Math.PI
  if (sweep && delta < 0) delta += 2 * Math.PI
  const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)))
  const step = delta / pieces
  const k = (4 / 3) * Math.tan(step / 4)
  const point = (theta: number): Point => ({ x: cx + rxa * Math.cos(theta) * cos - rya * Math.sin(theta) * sin, y: cy + rxa * Math.cos(theta) * sin + rya * Math.sin(theta) * cos })
  const derivative = (theta: number): Point => ({ x: -rxa * Math.sin(theta) * cos - rya * Math.cos(theta) * sin, y: -rxa * Math.sin(theta) * sin + rya * Math.cos(theta) * cos })
  const cubics: Cubic[] = []
  let current = from
  for (let piece = 0; piece < pieces; piece += 1) {
    const a = start + piece * step
    const b = a + step
    const end = piece === pieces - 1 ? to : point(b)
    const da = derivative(a)
    const db = derivative(b)
    cubics.push([current, { x: current.x + k * da.x, y: current.y + k * da.y }, { x: end.x - k * db.x, y: end.y - k * db.y }, end])
    current = end
  }
  return cubics
}

type Builder = { paths: VectorPath[]; points: VectorPoint[]; start: Point | null }

function corner(point: Point): VectorPoint {
  return { x: point.x, y: point.y, pointType: "corner" }
}

function finish(builder: Builder, closed: boolean, nextId: () => string) {
  const points = builder.points
  if (points.length === 0) return
  if (closed && points.length > 1) {
    const first = points[0] as VectorPoint
    const last = points[points.length - 1] as VectorPoint
    if (same(first, last)) {
      points.pop()
      if (last.inHandle != null) first.inHandle = last.inHandle
    }
  }
  builder.paths.push({ id: nextId(), closed, points: points.map(classify) })
  builder.points = []
}

export function classify(point: VectorPoint): VectorPoint {
  const { inHandle, outHandle } = point
  if (inHandle == null || outHandle == null || same(inHandle, point) || same(outHandle, point)) return { ...point, pointType: inHandle == null && outHandle == null ? "corner" : point.pointType === "corner" ? "corner" : point.pointType }
  const ax = inHandle.x - point.x
  const ay = inHandle.y - point.y
  const bx = outHandle.x - point.x
  const by = outHandle.y - point.y
  const cross = ax * by - ay * bx
  const dot = ax * bx + ay * by
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by)
  if (lengths === 0 || Math.abs(cross) / lengths > 0.02 || dot > 0) return { ...point, pointType: "corner" }
  return { ...point, pointType: Math.abs(Math.hypot(ax, ay) - Math.hypot(bx, by)) < 0.01 * Math.max(1, Math.hypot(ax, ay)) ? "symmetric" : "smooth" }
}

export function parsePathData(d: string, prefix = "p"): VectorPath[] {
  const tokens = tokenize(d)
  const builder: Builder = { paths: [], points: [], start: null }
  let counter = 0
  const nextId = () => prefix + String((counter += 1))
  let at = 0
  let command = ""
  let cursor: Point = { x: 0, y: 0 }
  let lastCubic: Point | null = null
  let lastQuad: Point | null = null
  const read = (): number => {
    const value = tokens[at]
    if (typeof value !== "number") throw new Error("path data is missing a number after " + command)
    at += 1
    return value
  }
  const push = (cubic: Cubic) => {
    const previous = builder.points[builder.points.length - 1]
    if (previous === undefined) builder.points.push(corner(cubic[0]))
    const tail = builder.points[builder.points.length - 1] as VectorPoint
    if (!same(cubic[1], cubic[0])) tail.outHandle = { x: cubic[1].x, y: cubic[1].y }
    const end: VectorPoint = corner(cubic[3])
    if (!same(cubic[2], cubic[3])) end.inHandle = { x: cubic[2].x, y: cubic[2].y }
    builder.points.push(end)
  }
  while (at < tokens.length) {
    const token = tokens[at]
    if (typeof token === "string") {
      command = token
      at += 1
    } else if (command === "") throw new Error("path data must start with a command")
    const relative = command === command.toLowerCase()
    const base = relative ? cursor : { x: 0, y: 0 }
    const upper = command.toUpperCase()
    if (upper === "Z") {
      finish(builder, true, nextId)
      cursor = builder.start ?? cursor
      lastCubic = null
      lastQuad = null
      command = ""
      continue
    }
    if (upper === "M") {
      finish(builder, false, nextId)
      cursor = { x: base.x + read(), y: base.y + read() }
      builder.start = cursor
      builder.points.push(corner(cursor))
      command = relative ? "l" : "L"
      lastCubic = null
      lastQuad = null
      continue
    }
    if (builder.points.length === 0) builder.points.push(corner(cursor))
    if (upper === "L" || upper === "H" || upper === "V") {
      const x = upper === "V" ? cursor.x : base.x + read()
      const y = upper === "H" ? cursor.y : base.y + read()
      const to = { x, y }
      push([cursor, cursor, to, to])
      cursor = to
      lastCubic = null
      lastQuad = null
    } else if (upper === "C" || upper === "S") {
      const c1: Point = upper === "C" ? { x: base.x + read(), y: base.y + read() } : lastCubic === null ? cursor : { x: 2 * cursor.x - lastCubic.x, y: 2 * cursor.y - lastCubic.y }
      const c2 = { x: base.x + read(), y: base.y + read() }
      const to = { x: base.x + read(), y: base.y + read() }
      push([cursor, c1, c2, to])
      cursor = to
      lastCubic = c2
      lastQuad = null
    } else if (upper === "Q" || upper === "T") {
      const q: Point = upper === "Q" ? { x: base.x + read(), y: base.y + read() } : lastQuad === null ? cursor : { x: 2 * cursor.x - lastQuad.x, y: 2 * cursor.y - lastQuad.y }
      const to = { x: base.x + read(), y: base.y + read() }
      push([cursor, { x: cursor.x + (2 / 3) * (q.x - cursor.x), y: cursor.y + (2 / 3) * (q.y - cursor.y) }, { x: to.x + (2 / 3) * (q.x - to.x), y: to.y + (2 / 3) * (q.y - to.y) }, to])
      cursor = to
      lastQuad = q
      lastCubic = null
    } else if (upper === "A") {
      const rx = read()
      const ry = read()
      const angle = read()
      const large = read() !== 0
      const sweep = read() !== 0
      const to = { x: base.x + read(), y: base.y + read() }
      for (const cubic of arcToCubics(cursor, rx, ry, angle, large, sweep, to)) push(cubic)
      cursor = to
      lastCubic = null
      lastQuad = null
    }
  }
  finish(builder, false, nextId)
  return builder.paths.filter((path) => path.points.length > 0)
}

function extremes(a: number, b: number, c: number, d: number): number[] {
  const qa = -a + 3 * b - 3 * c + d
  const qb = 2 * (a - 2 * b + c)
  const qc = b - a
  const roots: number[] = []
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) > 1e-12) roots.push(-qc / qb)
  } else {
    const disc = qb * qb - 4 * qa * qc
    if (disc >= 0) {
      const sq = Math.sqrt(disc)
      roots.push((-qb + sq) / (2 * qa), (-qb - sq) / (2 * qa))
    }
  }
  return roots.filter((t) => t > 0 && t < 1)
}

export function cubicAt(cubic: Cubic, t: number): Point {
  const [p0, p1, p2, p3] = cubic
  const u = 1 - t
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  }
}

export function pathsBounds(paths: readonly VectorPath[]): Bounds | null {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  const include = (point: Point) => {
    left = Math.min(left, point.x)
    top = Math.min(top, point.y)
    right = Math.max(right, point.x)
    bottom = Math.max(bottom, point.y)
  }
  for (const path of paths) {
    for (const point of path.points) include(point)
    for (const cubic of segments(path)) {
      for (const t of [...extremes(cubic[0].x, cubic[1].x, cubic[2].x, cubic[3].x), ...extremes(cubic[0].y, cubic[1].y, cubic[2].y, cubic[3].y)]) include(cubicAt(cubic, t))
    }
  }
  return Number.isFinite(left) ? { x: left, y: top, width: right - left, height: bottom - top } : null
}

export function mapPaths(paths: readonly VectorPath[], map: (point: Point) => Point): VectorPath[] {
  return paths.map((path) => ({
    ...path,
    points: path.points.map((point) => {
      const moved: VectorPoint = { ...map(point), pointType: point.pointType }
      if (point.inHandle != null) moved.inHandle = map(point.inHandle)
      if (point.outHandle != null) moved.outHandle = map(point.outHandle)
      return moved
    }),
  }))
}

export function normalizePaths(paths: readonly VectorPath[]): { paths: VectorPath[]; bounds: Bounds } | null {
  const bounds = pathsBounds(paths)
  if (bounds === null) return null
  const width = Math.max(1, bounds.width)
  const height = Math.max(1, bounds.height)
  return { paths: mapPaths(paths, (point) => ({ x: Math.round((point.x - bounds.x) * 1000) / 1000, y: Math.round((point.y - bounds.y) * 1000) / 1000 })), bounds: { ...bounds, width, height } }
}

export function scaleVector(vector: VectorProps, width: number, height: number): VectorProps {
  const sx = width / Math.max(1e-6, vector.viewBox.width)
  const sy = height / Math.max(1e-6, vector.viewBox.height)
  const round3 = (value: number) => Math.round(value * 1000) / 1000
  return { ...vector, viewBox: { width: Math.max(1, width), height: Math.max(1, height) }, paths: mapPaths(vector.paths, (point) => ({ x: round3(point.x * sx), y: round3(point.y * sy) })) }
}

export function splitCubic(cubic: Cubic, t: number): [Cubic, Cubic] {
  const lerp = (a: Point, b: Point): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  const [p0, p1, p2, p3] = cubic
  const a = lerp(p0, p1)
  const b = lerp(p1, p2)
  const c = lerp(p2, p3)
  const d = lerp(a, b)
  const e = lerp(b, c)
  const mid = lerp(d, e)
  return [
    [p0, a, d, mid],
    [mid, e, c, p3],
  ]
}

export function insertPoint(path: VectorPath, segment: number, t: number): VectorPath {
  const cubic = segments(path)[segment]
  if (cubic === undefined) return path
  const [left, right] = splitCubic(cubic, t)
  const count = path.points.length
  const nextIndex = (segment + 1) % count
  const straight = !curved(path.points[segment] as VectorPoint, path.points[nextIndex] as VectorPoint)
  const points = path.points.map((point) => ({ ...point }))
  const from = points[segment] as VectorPoint
  const to = points[nextIndex] as VectorPoint
  const mid: VectorPoint = { x: left[3].x, y: left[3].y, pointType: straight ? "corner" : "smooth" }
  if (!straight) {
    from.outHandle = left[1]
    mid.inHandle = left[2]
    mid.outHandle = right[1]
    to.inHandle = right[2]
  }
  points.splice(segment + 1, 0, mid)
  return { ...path, points }
}

export function nearestOnPath(path: VectorPath, target: Point, project: (point: Point) => Point = (point) => point): { segment: number; t: number; distance: number } | null {
  let best: { segment: number; t: number; distance: number } | null = null
  segments(path).forEach((cubic, segment) => {
    for (let step = 1; step < 64; step += 1) {
      const t = step / 64
      const point = project(cubicAt(cubic, t))
      const distance = Math.hypot(point.x - target.x, point.y - target.y)
      if (best === null || distance < best.distance) best = { segment, t, distance }
    }
  })
  return best
}

export function movePoint(point: VectorPoint, dx: number, dy: number): VectorPoint {
  const shift = (handle: Point | null | undefined) => (handle == null ? handle : { x: handle.x + dx, y: handle.y + dy })
  return { ...point, x: point.x + dx, y: point.y + dy, inHandle: shift(point.inHandle), outHandle: shift(point.outHandle) }
}

export function moveHandle(point: VectorPoint, which: "inHandle" | "outHandle", to: Point, breakSymmetry: boolean): VectorPoint {
  const next: VectorPoint = { ...point, [which]: to }
  if (breakSymmetry || point.pointType === "corner") return { ...next, pointType: breakSymmetry ? "corner" : point.pointType }
  const other = which === "inHandle" ? "outHandle" : "inHandle"
  const dx = point.x - to.x
  const dy = point.y - to.y
  if (point.pointType === "symmetric") return { ...next, [other]: { x: point.x + dx, y: point.y + dy } }
  const existing = point[other]
  const length = existing == null ? Math.hypot(dx, dy) : Math.hypot(existing.x - point.x, existing.y - point.y)
  const scale = Math.hypot(dx, dy) === 0 ? 0 : length / Math.hypot(dx, dy)
  return { ...next, [other]: { x: point.x + dx * scale, y: point.y + dy * scale } }
}

export function setPointType(point: VectorPoint, type: PointType, prev: Point | null, next: Point | null): VectorPoint {
  if (type === "corner") return { ...point, pointType: type, inHandle: null, outHandle: null }
  const before = prev ?? { x: point.x - 30, y: point.y }
  const after = next ?? { x: point.x + 30, y: point.y }
  const dx = (after.x - before.x) / 6
  const dy = (after.y - before.y) / 6
  return { ...point, pointType: type, inHandle: { x: point.x - dx, y: point.y - dy }, outHandle: { x: point.x + dx, y: point.y + dy } }
}

function multiply(a: Matrix, b: Matrix): Matrix {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
}

export function parseTransform(value: string | undefined): Matrix {
  let matrix = IDENTITY
  if (value === undefined) return matrix
  for (const match of value.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const args = (match[2] as string).split(/[\s,]+/).filter((part) => part !== "").map(Number)
    const [a = 0, b, c] = args
    let next: Matrix = IDENTITY
    if (match[1] === "matrix" && args.length === 6) next = args as Matrix
    else if (match[1] === "translate") next = [1, 0, 0, 1, a, b ?? 0]
    else if (match[1] === "scale") next = [a, 0, 0, b ?? a, 0, 0]
    else if (match[1] === "rotate") {
      const r = (a * Math.PI) / 180
      const rotation: Matrix = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]
      next = b === undefined ? rotation : multiply(multiply([1, 0, 0, 1, b, c ?? 0], rotation), [1, 0, 0, 1, -b, -(c ?? 0)])
    } else if (match[1] === "skewX") next = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0]
    else if (match[1] === "skewY") next = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0]
    matrix = multiply(matrix, next)
  }
  return matrix
}

function apply(matrix: Matrix, point: Point): Point {
  return { x: matrix[0] * point.x + matrix[2] * point.y + matrix[4], y: matrix[1] * point.x + matrix[3] * point.y + matrix[5] }
}

function attributes(source: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) found[match[1] as string] = match[3] ?? match[4] ?? ""
  return found
}

const K = 0.5522847498

function ellipseD(cx: number, cy: number, rx: number, ry: number): string {
  const ox = rx * K
  const oy = ry * K
  return ["M", cx + rx, cy, "C", cx + rx, cy + oy, cx + ox, cy + ry, cx, cy + ry, "C", cx - ox, cy + ry, cx - rx, cy + oy, cx - rx, cy, "C", cx - rx, cy - oy, cx - ox, cy - ry, cx, cy - ry, "C", cx + ox, cy - ry, cx + rx, cy - oy, cx + rx, cy, "Z"].join(" ")
}

function rectD(x: number, y: number, width: number, height: number, rx: number, ry: number): string {
  if (rx <= 0 && ry <= 0) return ["M", x, y, "H", x + width, "V", y + height, "H", x, "Z"].join(" ")
  const r = Math.min(rx || ry, width / 2)
  const s = Math.min(ry || rx, height / 2)
  return ["M", x + r, y, "H", x + width - r, "A", r, s, 0, 0, 1, x + width, y + s, "V", y + height - s, "A", r, s, 0, 0, 1, x + width - r, y + height, "H", x + r, "A", r, s, 0, 0, 1, x, y + height - s, "V", y + s, "A", r, s, 0, 0, 1, x + r, y, "Z"].join(" ")
}

function shapeD(tag: string, attrs: Record<string, string>): string | null {
  const n = (key: string) => Number.parseFloat(attrs[key] ?? "0") || 0
  if (tag === "path") return attrs.d ?? null
  if (tag === "rect") return rectD(n("x"), n("y"), n("width"), n("height"), n("rx"), n("ry"))
  if (tag === "circle") return ellipseD(n("cx"), n("cy"), n("r"), n("r"))
  if (tag === "ellipse") return ellipseD(n("cx"), n("cy"), n("rx"), n("ry"))
  if (tag === "line") return ["M", n("x1"), n("y1"), "L", n("x2"), n("y2")].join(" ")
  if (tag === "polyline" || tag === "polygon") {
    const values = (attrs.points ?? "").split(/[\s,]+/).filter((part) => part !== "").map(Number)
    if (values.length < 4) return null
    const pairs: string[] = []
    for (let at = 0; at + 1 < values.length; at += 2) pairs.push((at === 0 ? "M" : "L") + String(values[at]) + " " + String(values[at + 1]))
    return pairs.join(" ") + (tag === "polygon" ? " Z" : "")
  }
  return null
}

export function svgToPaths(markup: string, limits = { paths: 64, points: 4000 }): VectorPath[] {
  const trimmed = markup.trim()
  if (!trimmed.startsWith("<")) return parsePathData(trimmed)
  const stack: Matrix[] = [IDENTITY]
  const paths: VectorPath[] = []
  let counter = 0
  const source = trimmed.replace(/<!--[\s\S]*?-->/g, "").replace(/<(defs|clipPath|mask|symbol|style|title|desc|metadata)\b[\s\S]*?<\/\1>/gi, "")
  for (const match of source.matchAll(/<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g)) {
    const closing = match[1] === "/"
    const tag = (match[2] as string).toLowerCase()
    const selfClosing = match[4] === "/"
    if (closing) {
      if (tag === "g" || tag === "svg") stack.pop()
      continue
    }
    const attrs = attributes(match[3] ?? "")
    const parent = stack[stack.length - 1] ?? IDENTITY
    const matrix = multiply(parent, parseTransform(attrs.transform))
    if (tag === "g" || tag === "svg") {
      if (!selfClosing) stack.push(tag === "svg" ? parent : matrix)
      continue
    }
    const d = shapeD(tag, attrs)
    if (d === null) continue
    for (const path of parsePathData(d)) {
      counter += 1
      paths.push({ ...mapPaths([path], (point) => apply(matrix, point))[0] as VectorPath, id: "p" + String(counter) })
    }
    if (paths.length > limits.paths) throw new Error("the SVG has more than " + String(limits.paths) + " paths")
  }
  if (paths.reduce((sum, path) => sum + path.points.length, 0) > limits.points) throw new Error("the SVG has more than " + String(limits.points) + " points")
  return paths
}
