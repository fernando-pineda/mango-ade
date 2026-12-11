import { gradientLine, radialRadius, type Paint, type Scene, type SceneNode } from "./export-scene"

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function n(value: number): string {
  return String(Math.round(value * 100) / 100)
}

class Defs {
  items: string[] = []
  counter = 0
  next(prefix: string): string {
    this.counter += 1
    return `${prefix}${String(this.counter)}`
  }
}

function roundedPath(x: number, y: number, width: number, height: number, [tl, tr, br, bl]: readonly number[]): string {
  const a = tl ?? 0
  const b = tr ?? 0
  const c = br ?? 0
  const d = bl ?? 0
  return `M${n(x + a)} ${n(y)}H${n(x + width - b)}${b > 0 ? `A${n(b)} ${n(b)} 0 0 1 ${n(x + width)} ${n(y + b)}` : ""}V${n(y + height - c)}${c > 0 ? `A${n(c)} ${n(c)} 0 0 1 ${n(x + width - c)} ${n(y + height)}` : ""}H${n(x + d)}${d > 0 ? `A${n(d)} ${n(d)} 0 0 1 ${n(x)} ${n(y + height - d)}` : ""}V${n(y + a)}${a > 0 ? `A${n(a)} ${n(a)} 0 0 1 ${n(x + a)} ${n(y)}` : ""}Z`
}

function shape(node: SceneNode, inset = 0): { tag: string; attrs: string } {
  const x = node.x + inset
  const y = node.y + inset
  const width = Math.max(0, node.width - inset * 2)
  const height = Math.max(0, node.height - inset * 2)
  const radii = node.radii.map((radius) => Math.max(0, radius - inset))
  if (radii.every((radius) => radius === radii[0])) return { tag: "rect", attrs: `x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}"${(radii[0] ?? 0) > 0 ? ` rx="${n(radii[0] ?? 0)}"` : ""}` }
  return { tag: "path", attrs: `d="${roundedPath(x, y, width, height, radii)}"` }
}

function paint(defs: Defs, value: Paint, x: number, y: number, width: number, height: number): string {
  if (value.kind === "solid") return esc(value.color)
  const id = defs.next("g")
  const stops = value.gradient.stops.map((stop) => `<stop offset="${n(stop.at)}%" stop-color="${esc(stop.color)}"/>`).join("")
  if (value.gradient.type === "radial") defs.items.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(x + width / 2)}" cy="${n(y + height / 2)}" r="${n(radialRadius(width, height))}">${stops}</radialGradient>`)
  else {
    const line = gradientLine(value.gradient.angle, x, y, width, height)
    defs.items.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(line.x1)}" y1="${n(line.y1)}" x2="${n(line.x2)}" y2="${n(line.y2)}">${stops}</linearGradient>`)
  }
  return `url(#${id})`
}

function layerId(name: string, used: Set<string>): string {
  const stem = name.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "layer"
  const safe = /^[A-Za-z_]/.test(stem) ? stem : `layer-${stem}`
  let id = safe
  for (let at = 2; used.has(id); at += 1) id = `${safe}-${String(at)}`
  used.add(id)
  return id
}

function filter(defs: Defs, node: SceneNode): string | null {
  const outer = node.shadows.filter((shadow) => !shadow.inset)
  if (outer.length === 0 && node.blur === 0) return null
  const id = defs.next("f")
  const parts = outer.map((shadow) => `<feDropShadow dx="${n(shadow.x)}" dy="${n(shadow.y)}" stdDeviation="${n(shadow.blur / 2)}" flood-color="${esc(shadow.color)}"/>`)
  if (node.blur > 0) parts.push(`<feGaussianBlur stdDeviation="${n(node.blur / 2)}"/>`)
  defs.items.push(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${parts.join("")}</filter>`)
  return id
}

function write(node: SceneNode, defs: Defs, used: Set<string>, out: string[], depth: number) {
  const pad = "  ".repeat(depth)
  const id = layerId(node.name, used)
  const filterId = filter(defs, node)
  const attrs = [`id="${esc(id)}"`, `data-name="${esc(node.name)}"`, `data-kind="${esc(node.kind)}"`]
  if (node.opacity < 1) attrs.push(`opacity="${n(node.opacity)}"`)
  if (filterId !== null) attrs.push(`filter="url(#${filterId})"`)
  out.push(`${pad}<g ${attrs.join(" ")}>`)
  const { tag, attrs: geometry } = shape(node)
  if (node.fill !== null) out.push(`${pad}  <${tag} ${geometry} fill="${paint(defs, node.fill, node.x, node.y, node.width, node.height)}"/>`)
  if (node.image !== null) {
    const clip = defs.next("c")
    defs.items.push(`<clipPath id="${clip}"><${tag} ${geometry}/></clipPath>`)
    out.push(`${pad}  <image href="${esc(node.image)}" x="${n(node.x)}" y="${n(node.y)}" width="${n(node.width)}" height="${n(node.height)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})"/>`)
  }
  if (node.vector !== null) {
    const vector = node.vector
    const fill = vector.fill === null ? "none" : paint(defs, vector.fill, 0, 0, vector.viewBox.width, vector.viewBox.height)
    const stroke = vector.stroke === null ? "" : ` stroke="${esc(vector.stroke)}" stroke-width="${n(vector.strokeWidth)}" stroke-linecap="${vector.linecap}" stroke-linejoin="${vector.linejoin}"${vector.dash === null ? "" : ` stroke-dasharray="${esc(vector.dash)}"`}`
    out.push(`${pad}  <svg x="${n(node.x)}" y="${n(node.y)}" width="${n(node.width)}" height="${n(node.height)}" viewBox="0 0 ${n(Math.max(1, vector.viewBox.width))} ${n(Math.max(1, vector.viewBox.height))}" preserveAspectRatio="none" overflow="visible"><path d="${esc(vector.d)}" fill="${fill}" fill-rule="${vector.fillRule}"${stroke}/></svg>`)
  }
  if (node.line !== null) out.push(`${pad}  <line x1="${n(node.x)}" y1="${n(node.y)}" x2="${n(node.x + node.width)}" y2="${n(node.y + node.height)}" stroke="${esc(node.line.color)}" stroke-width="${n(node.line.width)}" stroke-linecap="round"/>`)
  if (node.text !== null && node.text.lines.length > 0) {
    const text = node.text
    const fill = paint(defs, text.paint, node.x, node.y, node.width, node.height)
    const spacing = text.letterSpacing === 0 ? "" : ` letter-spacing="${n(text.letterSpacing)}"`
    const decoration = text.decoration === "none" || text.decoration === "" ? "" : ` text-decoration="${esc(text.decoration)}"`
    out.push(`${pad}  <text font-family="${esc(text.family)}" font-size="${n(text.size)}" font-weight="${String(text.weight)}"${text.style === "italic" ? ' font-style="italic"' : ""} fill="${fill}"${spacing}${decoration} xml:space="preserve">${text.lines.map((line) => `<tspan x="${n(node.x + line.x)}" y="${n(node.y + line.y)}">${esc(line.text)}</tspan>`).join("")}</text>`)
  }
  if (node.children.length > 0) {
    if (node.clip) {
      const clip = defs.next("c")
      defs.items.push(`<clipPath id="${clip}"><${tag} ${geometry}/></clipPath>`)
      out.push(`${pad}  <g clip-path="url(#${clip})">`)
      for (const child of node.children) write(child, defs, used, out, depth + 2)
      out.push(`${pad}  </g>`)
    } else for (const child of node.children) write(child, defs, used, out, depth + 1)
  }
  if (node.stroke !== null && node.stroke.width > 0) {
    const inner = shape(node, node.stroke.width / 2)
    const dash = node.stroke.dash.length === 0 ? "" : ` stroke-dasharray="${node.stroke.dash.map(n).join(" ")}"`
    out.push(`${pad}  <${inner.tag} ${inner.attrs} fill="none" stroke="${esc(node.stroke.color)}" stroke-width="${n(node.stroke.width)}"${dash}/>`)
  }
  out.push(`${pad}</g>`)
}

export function sceneSvg(scene: Scene): string {
  const defs = new Defs()
  const used = new Set<string>()
  const body: string[] = []
  for (const node of scene.nodes) write(node, defs, used, body, 1)
  const head = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n(scene.width)}" height="${n(scene.height)}" viewBox="0 0 ${n(scene.width)} ${n(scene.height)}" fill="none">`
  const defsBlock = defs.items.length === 0 ? "" : `\n  <defs>${defs.items.join("")}</defs>`
  return `${head}${defsBlock}\n${body.join("\n")}\n</svg>\n`
}
