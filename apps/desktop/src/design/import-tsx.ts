import { newNodeId } from "./ids"
import { colorToken } from "./tokens"
import type { AutoLayout, Bindable, DesignNode, Shadow, TextProps } from "./types"
import { normalizePaths, svgToPaths } from "./vector-math"

type Ast = { type: string; start?: number | null; end?: number | null; [key: string]: unknown }
type Attr = { name: string; value: Ast | null }

const TEXT_TAGS = new Set(["p", "span", "h1", "h2", "h3", "h4", "h5", "h6", "label", "a", "button", "strong", "em", "b", "i", "small", "li", "code", "blockquote", "figcaption", "td", "th", "dt", "dd"])
const HEADING_SIZE: Record<string, number> = { h1: 36, h2: 30, h3: 24, h4: 20, h5: 18, h6: 16 }
const TEXT_SIZES: Record<string, [number, number]> = { xs: [12, 16], sm: [14, 20], base: [16, 24], lg: [18, 28], xl: [20, 28], "2xl": [24, 32], "3xl": [30, 36], "4xl": [36, 40], "5xl": [48, 48], "6xl": [60, 60], "7xl": [72, 72], "8xl": [96, 96], "9xl": [128, 128] }
const WEIGHTS: Record<string, number> = { thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 }
const RADII: Record<string, number> = { none: 0, xs: 2, sm: 4, "": 4, md: 6, lg: 8, xl: 12, "2xl": 16, "3xl": 24, "4xl": 32, full: 9999 }
const SHADOWS: Record<string, string> = { "2xs": "0 1px rgb(0 0 0 / 0.05)", xs: "0 1px 2px 0 rgb(0 0 0 / 0.05)", sm: "0 1px 3px 0 rgb(0 0 0 / 0.1)", "": "0 1px 3px 0 rgb(0 0 0 / 0.1)", md: "0 4px 6px -1px rgb(0 0 0 / 0.1)", lg: "0 10px 15px -3px rgb(0 0 0 / 0.1)", xl: "0 20px 25px -5px rgb(0 0 0 / 0.1)", "2xl": "0 25px 50px -12px rgb(0 0 0 / 0.25)" }
const ITEMS: Record<string, AutoLayout["align"]> = { start: "start", center: "center", end: "end", stretch: "stretch", baseline: "start" }
const JUSTIFY_CLASSES: Record<string, AutoLayout["justify"]> = { start: "start", center: "center", end: "end", between: "space_between" }
const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000", transparent: "transparent", current: "currentColor" }
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]
const PALETTE: Record<string, string> = {
  slate: "f8fafc f1f5f9 e2e8f0 cbd5e1 94a3b8 64748b 475569 334155 1e293b 0f172a 020617",
  gray: "f9fafb f3f4f6 e5e7eb d1d5db 9ca3af 6b7280 4b5563 374151 1f2937 111827 030712",
  zinc: "fafafa f4f4f5 e4e4e7 d4d4d8 a1a1aa 71717a 52525b 3f3f46 27272a 18181b 09090b",
  neutral: "fafafa f5f5f5 e5e5e5 d4d4d4 a3a3a3 737373 525252 404040 262626 171717 0a0a0a",
  red: "fef2f2 fee2e2 fecaca fca5a5 f87171 ef4444 dc2626 b91c1c 991b1b 7f1d1d 450a0a",
  orange: "fff7ed ffedd5 fed7aa fdba74 fb923c f97316 ea580c c2410c 9a3412 7c2d12 431407",
  amber: "fffbeb fef3c7 fde68a fcd34d fbbf24 f59e0b d97706 b45309 92400e 78350f 451a03",
  yellow: "fefce8 fef9c3 fef08a fde047 facc15 eab308 ca8a04 a16207 854d0e 713f12 422006",
  green: "f0fdf4 dcfce7 bbf7d0 86efac 4ade80 22c55e 16a34a 15803d 166534 14532d 052e16",
  emerald: "ecfdf5 d1fae5 a7f3d0 6ee7b7 34d399 10b981 059669 047857 065f46 064e3b 022c22",
  teal: "f0fdfa ccfbf1 99f6e4 5eead4 2dd4bf 14b8a6 0d9488 0f766e 115e59 134e4a 042f2e",
  sky: "f0f9ff e0f2fe bae6fd 7dd3fc 38bdf8 0ea5e9 0284c7 0369a1 075985 0c4a6e 082f49",
  blue: "eff6ff dbeafe bfdbfe 93c5fd 60a5fa 3b82f6 2563eb 1d4ed8 1e40af 1e3a8a 172554",
  indigo: "eef2ff e0e7ff c7d2fe a5b4fc 818cf8 6366f1 4f46e5 4338ca 3730a3 312e81 1e1b4b",
  violet: "f5f3ff ede9fe ddd6fe c4b5fd a78bfa 8b5cf6 7c3aed 6d28d9 5b21b6 4c1d95 2e1065",
  purple: "faf5ff f3e8ff e9d5ff d8b4fe c084fc a855f7 9333ea 7e22ce 6b21a8 581c87 3b0764",
  pink: "fdf2f8 fce7f3 fbcfe8 f9a8d4 f472b6 ec4899 db2777 be185d 9d174d 831843 500724",
  rose: "fff1f2 ffe4e6 fecdd3 fda4af fb7185 f43f5e e11d48 be123c 9f1239 881337 4c0519",
}

export type ImportResult = { nodes: DesignNode[]; warnings: string[]; name: string }

function paletteColor(name: string): string | null {
  if (name in NAMED) return NAMED[name] ?? null
  const match = /^([a-z]+)-(\d+)(?:\/(\d+))?$/.exec(name)
  if (match === null) return null
  const family = PALETTE[match[1] ?? ""]
  const at = SHADES.indexOf(Number(match[2]))
  const hex = family?.split(" ")[at]
  if (hex === undefined) return null
  if (match[3] === undefined) return `#${hex}`
  const alpha = Math.round((Number(match[3]) / 100) * 255).toString(16).padStart(2, "0")
  return `#${hex}${alpha}`
}

function unescapeArb(value: string): string {
  return value.replace(/\\_/g, "\uE000").replace(/_/g, " ").replace(/\uE000/g, "_")
}

function length(value: string, base = 16): number | null {
  const trimmed = value.trim()
  const match = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(trimmed)
  if (match === null) return null
  const amount = Number(match[1])
  return match[2] === "rem" || match[2] === "em" ? amount * base : amount
}

function scaleValue(token: string): number | null {
  if (token.startsWith("[") && token.endsWith("]")) return length(unescapeArb(token.slice(1, -1)))
  if (token === "px") return 1
  if (/^\d+(\.\d+)?$/.test(token)) return Number(token) * 4
  return null
}

function arbitrary(token: string): string | null {
  return token.startsWith("[") && token.endsWith("]") ? unescapeArb(token.slice(1, -1)) : null
}

function tokenOf(value: string, pattern: RegExp): string | null {
  return pattern.exec(value.replace(/,[^,)]*\)$/, ")"))?.[1] ?? null
}

function fallbackOf(value: string): string | null {
  return /^var\(--[a-z0-9-]+,(.+)\)$/.exec(value)?.[1]?.trim() ?? null
}

function amountOf(token: string): number | null {
  const raw = arbitrary(token)
  const fallback = raw === null ? null : fallbackOf(raw)
  return fallback === null ? scaleValue(token) : length(fallback)
}

type Box = {
  width: number | null
  height: number | null
  fullWidth: boolean
  left: number | null
  top: number | null
  absolute: boolean
  fill: string | null
  radius: number
  corners: [number, number, number, number] | null
  stroke: { color: string; width: number; style: "solid" | "dashed" | "dotted" } | null
  opacity: number
  shadows: Shadow[]
  blur: number | null
  backdropBlur: number | null
  blend: DesignNode["style"]["blendMode"]
  layout: AutoLayout | null
  declared: boolean
  clip: boolean
  text: Partial<TextProps>
  color: string | null
  bindings: Partial<Record<Bindable, string>>
  colSpan: number
  rowSpan: number
  hidden: boolean
}

function emptyBox(): Box {
  return { width: null, height: null, fullWidth: false, left: null, top: null, absolute: false, fill: null, radius: 0, corners: null, stroke: null, opacity: 1, shadows: [], blur: null, backdropBlur: null, blend: null, layout: null, declared: false, clip: false, text: {}, color: null, bindings: {}, colSpan: 1, rowSpan: 1, hidden: false }
}

function layoutOf(box: Box): AutoLayout {
  box.layout ??= { mode: "flex", direction: "row", gap: 0, padding: [0, 0, 0, 0], align: "start", justify: "start", wrap: false }
  return box.layout
}

function parseShadow(value: string): Shadow[] {
  const layers: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < value.length; at += 1) {
    if (value[at] === "(") depth += 1
    else if (value[at] === ")") depth -= 1
    else if (value[at] === "," && depth === 0) {
      layers.push(value.slice(start, at))
      start = at + 1
    }
  }
  layers.push(value.slice(start))
  return layers.flatMap((layer) => {
    const inset = /\binset\b/.test(layer)
    const colorMatch = /(rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|#[0-9a-fA-F]{3,8}|var\([^)]*\)|\b[a-z]+\b(?!\())/.exec(layer.replace(/\binset\b/, ""))
    const numbers = layer.replace(colorMatch?.[0] ?? "", "").match(/-?\d*\.?\d+(px)?/g) ?? []
    const [x, y, blur, spread] = numbers.map((part) => Number.parseFloat(part))
    if (x === undefined || y === undefined) return []
    return [{ x, y, blur: blur ?? 0, spread: spread ?? 0, color: colorMatch?.[0] ?? "rgb(0 0 0 / 0.2)", inset }]
  })
}

function applyPadding(box: Box, side: string, amount: number | null, raw: string | null) {
  const layout = layoutOf(box)
  if (raw !== null && side === "") {
    const token = tokenOf(raw, /^var\(--ds-space-([a-z0-9-]+)\)$/)
    if (token !== null) {
      box.bindings.padding = token
      const fallback = fallbackOf(raw)
      const amount = fallback === null ? null : length(fallback)
      if (amount !== null) layout.padding = [amount, amount, amount, amount]
      return
    }
    const parts = raw.split(" ").map((part) => length(part) ?? 0)
    if (parts.length === 4) {
      layout.padding = [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0]
      return
    }
    if (parts.length === 2) {
      layout.padding = [parts[0] ?? 0, parts[1] ?? 0, parts[0] ?? 0, parts[1] ?? 0]
      return
    }
  }
  if (amount === null) return
  const [top, right, bottom, left] = layout.padding
  layout.padding = side === "" ? [amount, amount, amount, amount] : side === "x" ? [top, amount, bottom, amount] : side === "y" ? [amount, right, amount, left] : side === "t" ? [amount, right, bottom, left] : side === "r" ? [top, amount, bottom, left] : side === "b" ? [top, right, amount, left] : [top, right, bottom, amount]
}

function colorValue(token: string): string | null {
  return arbitrary(token) ?? paletteColor(token)
}

function applyClass(box: Box, raw: string) {
  const important = raw.replace(/^!/, "")
  if (/:/.test(important.replace(/\[.*\]/, ""))) return
  const cls = important
  const dash = (prefix: string) => (cls.startsWith(prefix + "-") ? cls.slice(prefix.length + 1) : null)
  if (cls === "hidden") box.hidden = true
  else if (cls === "absolute" || cls === "fixed") box.absolute = true
  else if (cls === "flex" || cls === "inline-flex") {
    layoutOf(box).mode = "flex"
    box.declared = true
  } else if (cls === "grid" || cls === "inline-grid") {
    box.declared = true
    const layout = layoutOf(box)
    layout.mode = "grid"
    layout.direction = "row"
  } else if (cls === "flex-col") layoutOf(box).direction = "column"
  else if (cls === "flex-row") layoutOf(box).direction = "row"
  else if (cls === "flex-wrap") layoutOf(box).wrap = true
  else if (cls === "overflow-hidden" || cls === "overflow-clip") box.clip = true
  else if (cls === "w-full" || cls === "w-screen") box.fullWidth = true
  else if (cls === "rounded-full") box.radius = 9999
  else if (cls === "underline") box.text.decoration = "underline"
  else if (cls === "line-through") box.text.decoration = "line-through"
  else if (cls === "uppercase" || cls === "lowercase" || cls === "capitalize") box.text.transform = cls
  else if (cls === "border") box.stroke = { color: box.stroke?.color ?? "#e5e7eb", width: 1, style: box.stroke?.style ?? "solid" }
  else if (cls === "border-dashed" || cls === "border-dotted") box.stroke = { color: box.stroke?.color ?? "#e5e7eb", width: box.stroke?.width ?? 1, style: cls === "border-dashed" ? "dashed" : "dotted" }
  else if (cls.startsWith("mix-blend-")) box.blend = cls.slice(10) as Box["blend"]
  else if (cls.startsWith("items-")) layoutOf(box).align = ITEMS[cls.slice(6)] ?? "start"
  else if (cls.startsWith("justify-")) layoutOf(box).justify = JUSTIFY_CLASSES[cls.slice(8)] ?? "start"
  else if (cls === "grid-flow-col") layoutOf(box).autoFlow = "column"
  else if (cls === "grid-flow-row-dense" || cls === "grid-flow-dense") layoutOf(box).autoFlow = "dense"
  else if (dash("grid-cols") !== null || dash("grid-rows") !== null) {
    const value = (dash("grid-cols") ?? dash("grid-rows")) as string
    const raw = arbitrary(value)
    const repeat = raw === null ? null : /^repeat\((\d+),\s*minmax\(0,\s*1fr\)\)$/.exec(raw)
    const track = repeat?.[1] ?? raw ?? value
    const layout = layoutOf(box)
    if (cls.startsWith("grid-cols")) layout.columns = track
    else layout.rows = track
  } else if (dash("col-span") !== null) box.colSpan = Number(dash("col-span")) || 1
  else if (dash("row-span") !== null) box.rowSpan = Number(dash("row-span")) || 1
  else if (/^(w|h|size)-/.test(cls)) {
    const value = cls.slice(cls.indexOf("-") + 1)
    const amount = scaleValue(value)
    if (amount === null) return
    if (cls.startsWith("w-") || cls.startsWith("size-")) box.width = amount
    if (cls.startsWith("h-") || cls.startsWith("size-")) box.height = amount
  } else if (/^(left|top|inset)-/.test(cls)) {
    const amount = scaleValue(cls.slice(cls.indexOf("-") + 1))
    if (amount === null) return
    if (!cls.startsWith("top-")) box.left = amount
    if (!cls.startsWith("left-")) box.top = amount
  } else if (/^gap(-x|-y)?-/.test(cls)) {
    const value = cls.replace(/^gap(-x|-y)?-/, "")
    const raw = arbitrary(value)
    const token = raw === null ? null : tokenOf(raw, /^var\(--ds-space-([a-z0-9-]+)\)$/)
    const key: Bindable = cls.startsWith("gap-x-") ? "columnGap" : cls.startsWith("gap-y-") ? "rowGap" : "gap"
    if (token !== null) box.bindings[key] = token
    const amount = amountOf(value) ?? 0
    const layout = layoutOf(box)
    if (key === "gap") layout.gap = amount
    else if (key === "columnGap") layout.columnGap = amount
    else layout.rowGap = amount
  } else if (/^p[xytrbl]?-/.test(cls)) {
    const side = cls.slice(1, cls.indexOf("-"))
    const value = cls.slice(cls.indexOf("-") + 1)
    applyPadding(box, side, amountOf(value), arbitrary(value))
  } else if (/^rounded(-(tl|tr|br|bl))?(-|$)/.test(cls)) {
    const corner = /^rounded-(tl|tr|br|bl)/.exec(cls)?.[1]
    const value = cls.replace(/^rounded(-(tl|tr|br|bl))?-?/, "")
    const raw = arbitrary(value)
    const token = raw === null ? null : tokenOf(raw, /^var\(--ds-radius-([a-z0-9-]+)\)$/)
    if (token !== null) box.bindings.radius = token
    const amount = raw === null ? (RADII[value] ?? null) : length(fallbackOf(raw) ?? raw)
    if (amount === null) return
    if (corner === undefined) box.radius = amount
    else {
      box.corners ??= [box.radius, box.radius, box.radius, box.radius]
      box.corners[["tl", "tr", "br", "bl"].indexOf(corner)] = amount
    }
  } else if (cls.startsWith("ring-") || cls.startsWith("border-")) {
    const value = cls.slice(cls.indexOf("-") + 1)
    if (value === "inset") return
    const raw = arbitrary(value)
    const width = raw === null ? (/^\d+$/.test(value) ? Number(value) : null) : length(raw)
    const style = box.stroke?.style ?? "solid"
    if (width !== null) box.stroke = { color: box.stroke?.color ?? "#e5e7eb", width, style }
    else {
      const color = colorValue(value)
      if (color !== null) box.stroke = { color, width: box.stroke?.width ?? 1, style }
    }
  } else if (cls.startsWith("bg-")) {
    const color = colorValue(cls.slice(3))
    if (color !== null) box.fill = color
  } else if (cls.startsWith("opacity-")) {
    const value = cls.slice(8)
    box.opacity = arbitrary(value) === null ? Number(value) / 100 : Number(arbitrary(value))
  } else if (cls.startsWith("shadow")) {
    const value = cls.replace(/^shadow-?/, "")
    const raw = arbitrary(value)
    const token = raw === null ? null : tokenOf(raw, /^var\(--ds-shadow-([a-z0-9-]+)\)$/)
    if (token !== null) box.bindings.shadow = token
    else if (raw !== null) box.shadows = parseShadow(raw)
    else if (value in SHADOWS) box.shadows = parseShadow(SHADOWS[value] ?? "")
  } else if (cls.startsWith("backdrop-blur")) box.backdropBlur = scaleValue(cls.replace(/^backdrop-blur-?/, "")) ?? 8
  else if (cls.startsWith("blur")) box.blur = scaleValue(cls.replace(/^blur-?/, "")) ?? 8
  else if (cls.startsWith("text-")) {
    const value = cls.slice(5)
    if (value === "left" || value === "center" || value === "right" || value === "justify") box.text.align = value
    else if (value in TEXT_SIZES) {
      const [size, lineHeight] = TEXT_SIZES[value] ?? [16, 24]
      box.text.fontSize = size
      box.text.lineHeight ??= lineHeight / size
    } else {
      const raw = arbitrary(value)
      const sizeToken = raw === null ? null : tokenOf(raw, /^var\(--ds-font-([a-z0-9-]+)-size\)$/)
      if (sizeToken !== null) box.bindings.fontSize = sizeToken
      const size = raw === null ? null : length(fallbackOf(raw) ?? raw)
      if (size !== null) box.text.fontSize = size
      else if (sizeToken === null) {
        const color = colorValue(value)
        if (color !== null) box.color = color
      }
    }
  } else if (cls.startsWith("font-")) {
    const value = cls.slice(5)
    const raw = arbitrary(value)
    const token = raw === null ? null : tokenOf(raw, /^var\(--ds-font-([a-z0-9-]+)-weight\)$/)
    if (token !== null) box.bindings.fontWeight = token
    const weight = raw === null ? WEIGHTS[value] : Number(fallbackOf(raw) ?? raw)
    if (weight !== undefined && Number.isFinite(weight)) box.text.fontWeight = weight
  } else if (cls.startsWith("leading-")) {
    const raw = arbitrary(cls.slice(8))
    const token = raw === null ? null : tokenOf(raw, /^var\(--ds-font-([a-z0-9-]+)-line-height\)$/)
    if (token !== null) box.bindings.lineHeight = token
    if (raw !== null) {
      const match = /^(\d*\.?\d+)(px|em|%)?$/.exec(fallbackOf(raw) ?? raw)
      if (match !== null) {
        box.text.lineHeight = Number(match[1])
        box.text.lineHeightUnit = (match[2] ?? "") as TextProps["lineHeightUnit"]
      }
    }
  } else if (cls.startsWith("tracking-")) {
    const raw = arbitrary(cls.slice(9))
    const match = raw === null ? null : /^(-?\d*\.?\d+)(px|em|rem)?$/.exec(raw)
    if (match !== null) {
      box.text.letterSpacing = Number(match[1])
      box.text.letterSpacingUnit = (match[2] ?? "px") as TextProps["letterSpacingUnit"]
    }
  }
}

function literal(value: Ast | null): string | number | null {
  if (value === null) return null
  if (value.type === "StringLiteral") return value.value as string
  if (value.type === "NumericLiteral") return value.value as number
  if (value.type === "TemplateLiteral" && (value.expressions as Ast[]).length === 0) return ((value.quasis as Ast[])[0]?.value as { cooked: string } | undefined)?.cooked ?? ""
  if (value.type === "JSXExpressionContainer") return literal(value.expression as Ast)
  if (value.type === "UnaryExpression" && value.operator === "-") {
    const inner = literal(value.argument as Ast)
    return typeof inner === "number" ? -inner : null
  }
  return null
}

function styleObject(value: Ast | null): Record<string, string | number> {
  const expression = value?.type === "JSXExpressionContainer" ? (value.expression as Ast) : null
  if (expression?.type !== "ObjectExpression") return {}
  const out: Record<string, string | number> = {}
  for (const property of expression.properties as Ast[]) {
    if (property.type !== "ObjectProperty") continue
    const key = property.key as Ast
    const name = key.type === "Identifier" ? (key.name as string) : key.type === "StringLiteral" ? (key.value as string) : null
    const resolved = literal(property.value as Ast)
    if (name !== null && resolved !== null) out[name] = resolved
  }
  return out
}

function applyStyle(box: Box, style: Record<string, string | number>) {
  const size = (value: string | number | undefined) => (typeof value === "number" ? value : value === undefined ? null : length(value))
  for (const [key, value] of Object.entries(style)) {
    const text = String(value)
    if (key === "background" || key === "backgroundColor" || key === "backgroundImage") box.fill = text
    else if (key === "color") box.color = text
    else if (key === "width") box.width = size(value)
    else if (key === "height") box.height = size(value)
    else if (key === "left") box.left = size(value)
    else if (key === "top") box.top = size(value)
    else if (key === "borderRadius") box.radius = size(value) ?? box.radius
    else if (key === "boxShadow") box.shadows = parseShadow(text)
    else if (key === "opacity") box.opacity = Number(value)
    else if (key === "fontSize") box.text.fontSize = size(value) ?? undefined
    else if (key === "fontWeight") box.text.fontWeight = Number(value)
    else if (key === "fontFamily") {
      const token = tokenOf(text, /^var\(--ds-font-([a-z0-9-]+)-family\)$/)
      if (token !== null) box.bindings.fontFamily = token
      else box.text.fontFamily = text
    } else if (key === "lineHeight") box.text.lineHeight = Number.parseFloat(text)
    else if (key === "position" && (text === "absolute" || text === "fixed")) box.absolute = true
    else if (key === "--tw-ring-color" || key === "borderColor") box.stroke = { color: text, width: box.stroke?.width ?? 1, style: box.stroke?.style ?? "solid" }
  }
}

function attributes(element: Ast): Attr[] {
  return ((element.openingElement as Ast).attributes as Ast[])
    .filter((attr) => attr.type === "JSXAttribute")
    .map((attr) => {
      const name = attr.name as Ast
      return { name: name.type === "JSXNamespacedName" ? `${String((name.namespace as Ast).name)}:${String((name.name as Ast).name)}` : (name.name as string), value: attr.value as Ast | null }
    })
}

function tagName(element: Ast): string {
  const name = (element.openingElement as Ast).name as Ast
  if (name.type === "JSXIdentifier") return name.name as string
  if (name.type === "JSXMemberExpression") return `${tagName({ type: "x", openingElement: { type: "x", name: name.object } })}.${String((name.property as Ast).name)}`
  return "div"
}

type Child = { kind: "element"; node: Ast } | { kind: "text"; text: string }

function children(element: Ast): Child[] {
  const out: Child[] = []
  for (const child of (element.children as Ast[] | undefined) ?? []) {
    if (child.type === "JSXElement") out.push({ kind: "element", node: child })
    else if (child.type === "JSXFragment") out.push(...children(child))
    else if (child.type === "JSXText") {
      const text = (child.value as string).replace(/\s*\n\s*/g, " ")
      if (text.trim() !== "") out.push({ kind: "text", text })
    } else if (child.type === "JSXExpressionContainer") {
      const value = literal(child.expression as Ast)
      if (value !== null) out.push({ kind: "text", text: String(value) })
      else if ((child.expression as Ast).type === "JSXElement") out.push({ kind: "element", node: child.expression as Ast })
    }
  }
  return out
}

function base(name: string, kind: DesignNode["kind"], parent: string | null): DesignNode {
  return { id: newNodeId(), parent, name, kind, x: 0, y: 0, width: 100, height: 100, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null }
}

type Built = { nodes: DesignNode[]; width: number; height: number }

class Importer {
  warnings: string[] = []
  count = 0
  constructor(private readonly source: string) {}

  build(element: Ast, parent: string | null, available: number, root: boolean, parentLayout: AutoLayout | null): Built | null {
    this.count += 1
    if (this.count > 3000) {
      if (this.count === 3001) this.warnings.push("Stopped after 3000 elements")
      return null
    }
    const tag = tagName(element)
    const attrs = attributes(element)
    const box = emptyBox()
    const className = attrs.find((attr) => attr.name === "className" || attr.name === "class")
    const classes = String(literal(className?.value ?? null) ?? "").split(/\s+/).filter((cls) => cls !== "")
    for (const cls of classes) applyClass(box, cls)
    applyStyle(box, styleObject(attrs.find((attr) => attr.name === "style")?.value ?? null))
    if (box.hidden || tag === "br" || tag === "hr" || tag === "script" || tag === "style") return null
    const label = literal(attrs.find((attr) => attr.name === "data-name" || attr.name === "aria-label" || attr.name === "alt")?.value ?? null)
    const name = typeof label === "string" && label !== "" ? label : tag
    const kids = children(element)
    const inner = (width: number) => Math.max(0, width - (box.layout?.padding[1] ?? 0) - (box.layout?.padding[3] ?? 0))
    const width = box.width ?? (box.fullWidth || parentLayout?.direction === "column" || parentLayout?.mode === "grid" || parentLayout === null ? available : null)
    if (tag === "svg") return this.vector(element, box, name, parent, width ?? 24)
    if (tag === "img") {
      const node = this.styled(base(name, "rect", parent), box)
      node.style.fill ??= "#e5e7eb"
      node.width = box.width ?? 160
      node.height = box.height ?? 120
      this.warnings.push(`${name}: images import as placeholders; add the file in Assets`)
      return { nodes: [node], width: node.width, height: node.height }
    }
    const textOnly = kids.length > 0 && kids.every((kid) => kid.kind === "text")
    if (textOnly || (kids.length === 0 && TEXT_TAGS.has(tag) && box.fill === null)) {
      const content = kids.map((kid) => (kid.kind === "text" ? kid.text : "")).join("").trim()
      const fill = box.fullWidth || (parentLayout?.mode !== "grid" && parentLayout?.direction === "column" && parentLayout.align === "stretch")
      return this.text(tag, box, name === tag ? content.slice(0, 40) || tag : name, parent, content, width ?? available, fill)
    }
    const kind: DesignNode["kind"] = root ? "frame" : kids.length === 0 ? (box.radius >= 9999 ? "ellipse" : "rect") : "group"
    const node = this.styled(base(name, kind, parent), box)
    if (root) node.frame = { breakpoint: "custom", clip: true }
    const nodeWidth = width ?? null
    const elementKids = kids.filter((kid): kid is { kind: "element"; node: Ast } => kid.kind === "element")
    const absoluteKids = elementKids.filter((kid) => this.isAbsolute(kid.node))
    const flowKids = elementKids.filter((kid) => !this.isAbsolute(kid.node))
    if (!box.declared && flowKids.length > 0) box.layout = { mode: "flex", direction: "column", gap: box.layout?.gap ?? 0, padding: box.layout?.padding ?? [0, 0, 0, 0], align: "stretch", justify: "start", wrap: false }
    if (!box.declared && flowKids.length === 0 && box.layout !== null && node.kind !== "frame") box.layout = null
    const layout = box.layout
    node.layout = flowKids.length > 0 || layout?.mode != null ? layout : null
    const nodes: DesignNode[] = [node]
    const room = inner(nodeWidth ?? available)
    const builtFlow: Built[] = []
    const columns = layout?.mode === "grid" ? Math.max(1, Number.parseInt(layout.columns ?? "1", 10) || 1) : 1
    const gapX = layout?.columnGap ?? layout?.gap ?? 0
    for (const kid of node.layout === null ? [] : flowKids) {
      const childRoom = layout?.mode === "grid" ? (room - gapX * (columns - 1)) / columns : layout?.direction === "row" ? room : room
      const built = this.build(kid.node, node.id, childRoom, false, node.layout)
      if (built !== null) builtFlow.push(built)
    }
    for (const built of builtFlow) nodes.push(...built.nodes)
    for (const kid of node.layout === null ? elementKids : absoluteKids) {
      const built = this.build(kid.node, node.id, room, false, null)
      if (built === null) continue
      nodes.push(...built.nodes)
    }
    const flowSize = this.flowSize(node.layout, builtFlow, columns)
    const absoluteExtent = nodes
      .filter((child) => child.parent === node.id && node.layout === null)
      .reduce((extent, child) => ({ width: Math.max(extent.width, child.x + child.width), height: Math.max(extent.height, child.y + child.height) }), { width: 0, height: 0 })
    node.width = nodeWidth ?? Math.max(flowSize.width, absoluteExtent.width, 1)
    node.height = box.height ?? Math.max(flowSize.height, absoluteExtent.height, kids.length === 0 ? 40 : 1)
    return { nodes, width: node.width, height: node.height }
  }

  isAbsolute(element: Ast): boolean {
    const className = attributes(element).find((attr) => attr.name === "className")
    return /(^|\s)(absolute|fixed)(\s|$)/.test(String(literal(className?.value ?? null) ?? ""))
  }

  flowSize(layout: AutoLayout | null, built: readonly Built[], columns: number): { width: number; height: number } {
    if (layout === null || built.length === 0) return { width: 0, height: 0 }
    const [top, right, bottom, left] = layout.padding
    const gap = layout.gap
    if (layout.mode === "grid") {
      const rows: number[] = []
      built.forEach((item, at) => {
        const row = Math.floor(at / columns)
        rows[row] = Math.max(rows[row] ?? 0, item.height)
      })
      const width = Math.max(...built.map((item) => item.width)) * columns + (layout.columnGap ?? gap) * (columns - 1)
      return { width: width + left + right, height: rows.reduce((sum, height) => sum + height, 0) + (layout.rowGap ?? gap) * (rows.length - 1) + top + bottom }
    }
    const along = layout.direction === "row"
    const main = built.reduce((sum, item) => sum + (along ? item.width : item.height), 0) + gap * (built.length - 1)
    const cross = Math.max(...built.map((item) => (along ? item.height : item.width)))
    return along ? { width: main + left + right, height: cross + top + bottom } : { width: cross + left + right, height: main + top + bottom }
  }

  styled(node: DesignNode, box: Box): DesignNode {
    node.x = box.left ?? 0
    node.y = box.top ?? 0
    node.style = {
      fill: box.fill,
      stroke: box.stroke,
      radius: box.radius >= 9999 && node.kind !== "ellipse" ? Math.min(9999, box.radius) : box.radius,
      opacity: box.opacity,
      ...(box.corners === null ? {} : { corners: box.corners }),
      ...(box.shadows.length === 0 ? {} : { shadows: box.shadows.slice(0, 8) }),
      ...(box.blur === null ? {} : { blur: box.blur }),
      ...(box.backdropBlur === null ? {} : { backdropBlur: Math.min(250, box.backdropBlur) }),
      ...(box.blend === null || box.blend === undefined ? {} : { blendMode: box.blend }),
    }
    if (node.kind === "ellipse") node.style.radius = 0
    const bindings = Object.fromEntries(Object.entries(box.bindings).filter(([key]) => node.kind === "text" || !["fontSize", "fontWeight", "lineHeight", "fontFamily", "letterSpacing"].includes(key)))
    if (Object.keys(bindings).length > 0) node.bindings = bindings
    if (box.colSpan > 1 || box.rowSpan > 1) node.gridItem = { colSpan: box.colSpan, rowSpan: box.rowSpan }
    return node
  }

  text(tag: string, box: Box, name: string, parent: string | null, content: string, width: number, fill: boolean): Built {
    const node = this.styled(base(name, "text", parent), box)
    const fontSize = box.text.fontSize ?? HEADING_SIZE[tag] ?? 16
    const fontWeight = box.text.fontWeight ?? (tag in HEADING_SIZE || tag === "strong" || tag === "b" ? 700 : 400)
    const lineHeight = box.text.lineHeight ?? (tag in HEADING_SIZE ? 1.2 : 1.5)
    node.text = { content, fontSize, fontWeight, lineHeight, align: box.text.align ?? "left" }
    for (const key of ["lineHeightUnit", "letterSpacing", "letterSpacingUnit", "fontFamily", "transform", "decoration"] as const) {
      if (box.text[key] !== undefined) Object.assign(node.text, { [key]: box.text[key] })
    }
    const gradient = box.fill !== null && /gradient\(/.test(box.fill) ? box.fill : null
    node.style.fill = (gradient !== null && box.color === "transparent" ? gradient : box.color) ?? gradient ?? (colorToken(box.fill) === null ? null : box.fill)
    const lineBox = box.text.lineHeightUnit === "px" ? lineHeight : fontSize * lineHeight
    const natural = Math.ceil(content.length * fontSize * 0.55) + 2
    node.width = box.width ?? (fill ? width : Math.max(1, Math.min(width, natural)))
    const lines = content.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil((line.length * fontSize * 0.55) / Math.max(1, node.width))), 0)
    node.height = box.height ?? Math.ceil(lines * lineBox)
    return { nodes: [node], width: node.width, height: node.height }
  }

  vector(element: Ast, box: Box, name: string, parent: string | null, width: number): Built | null {
    const markup = this.source.slice(element.start ?? 0, element.end ?? 0)
    try {
      const normalized = normalizePaths(svgToPaths(markup))
      if (normalized === null) return null
      const node = this.styled(base(name, "vector", parent), box)
      const attrs = attributes(element)
      const viewBox = String(literal(attrs.find((attr) => attr.name === "viewBox")?.value ?? null) ?? "").split(/[\s,]+/).map(Number)
      const path = attributes((element.children as Ast[]).find((child) => child.type === "JSXElement") ?? element)
      const fill = literal(path.find((attr) => attr.name === "fill")?.value ?? null) ?? literal(attrs.find((attr) => attr.name === "fill")?.value ?? null)
      const stroke = literal(path.find((attr) => attr.name === "stroke")?.value ?? null) ?? literal(attrs.find((attr) => attr.name === "stroke")?.value ?? null)
      const strokeWidth = literal(path.find((attr) => attr.name === "strokeWidth")?.value ?? null)
      const viewWidth = viewBox[2] ?? normalized.bounds.width
      const viewHeight = viewBox[3] ?? normalized.bounds.height
      node.width = box.width ?? width
      node.height = box.height ?? Math.max(1, (node.width * viewHeight) / Math.max(1, viewWidth))
      node.vector = { viewBox: { width: Math.max(1, viewWidth), height: Math.max(1, viewHeight) }, paths: svgToPaths(markup), fillRule: "nonzero", strokeLinecap: "round", strokeLinejoin: "round" }
      node.style.fill = typeof fill === "string" && fill !== "none" ? fill : null
      node.style.stroke = typeof stroke === "string" && stroke !== "none" ? { color: stroke, width: typeof strokeWidth === "number" ? strokeWidth : 1 } : null
      return { nodes: [node], width: node.width, height: node.height }
    } catch (error) {
      this.warnings.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
}

function findJsx(node: unknown, depth = 0): Ast | null {
  if (depth > 60 || typeof node !== "object" || node === null) return null
  const ast = node as Ast
  if (ast.type === "JSXElement") return ast
  if (ast.type === "JSXFragment") return { ...ast, type: "JSXElement", openingElement: { type: "JSXOpeningElement", name: { type: "JSXIdentifier", name: "div" }, attributes: [] } }
  for (const [key, value] of Object.entries(ast)) {
    if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue
    const children = Array.isArray(value) ? value : [value]
    for (const child of children) {
      const found = findJsx(child, depth + 1)
      if (found !== null) return found
    }
  }
  return null
}

function defaultExport(program: Ast): unknown {
  const body = program.body as Ast[]
  return body.find((statement) => statement.type === "ExportDefaultDeclaration") ?? body.find((statement) => statement.type === "ExportNamedDeclaration") ?? program
}

export async function importTsx(source: string, fileName: string): Promise<ImportResult> {
  const { parse } = await import("@babel/parser")
  const ast = parse(source, { sourceType: "module", plugins: ["jsx", "typescript"], errorRecovery: true }) as unknown as { program: Ast; errors?: { message: string }[] }
  const jsx = findJsx(defaultExport(ast.program))
  if (jsx === null) throw new Error(`${fileName} has no JSX to import`)
  const importer = new Importer(source)
  const built = importer.build(jsx, null, 1440, true, null)
  if (built === null) throw new Error(`${fileName} has nothing visible to import`)
  const stem = fileName.split("/").pop()?.replace(/\.(t|j)sx$/, "") ?? "Imported"
  const root = built.nodes[0]
  if (root !== undefined && (root.name === "div" || root.name === "main" || root.name === "section")) root.name = stem
  return { nodes: built.nodes, warnings: [...(ast.errors ?? []).slice(0, 3).map((error) => error.message), ...importer.warnings], name: stem }
}
