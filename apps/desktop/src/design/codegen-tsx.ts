import { masonry, masonryColumns } from "./masonry"
import { shaderFallback } from "./shader-presets"
import { boundVar, fontVar, tokenVar } from "./tokens"
import { childrenOf, indexNodes, type PageIndex } from "./tree"
import type { Bindable, DesignNode, DesignTokens, LibraryItem } from "./types"
import { pathsToD } from "./vector-math"

export type CodegenContext = { library: readonly LibraryItem[]; assetName: (id: number) => string }

type Place = "root" | "absolute" | "flex" | "grid" | { x: number; y: number; width: number }

const JUSTIFY = { start: "justify-start", center: "justify-center", end: "justify-end", space_between: "justify-between" } as const
const ALIGN = { start: "items-start", center: "items-center", end: "items-end", stretch: "items-stretch" } as const
const BLEND = { normal: "", multiply: "mix-blend-multiply", screen: "mix-blend-screen", overlay: "mix-blend-overlay", darken: "mix-blend-darken", lighten: "mix-blend-lighten", "color-dodge": "mix-blend-color-dodge", difference: "mix-blend-difference" } as const
const MAX_INSTANCE_DEPTH = 4

export function componentName(name: string): string {
  const words = name.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter((word) => word !== "")
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("")
  return /^[A-Z]/.test(joined) ? joined : `Design${joined}`
}

export function fileName(name: string): string {
  return `${componentName(name)}.tsx`
}

function num(value: number): string {
  return String(Math.round(value * 100) / 100)
}

function px(value: number): string {
  return `${num(value)}px`
}

function arb(value: string): string {
  return value.trim().replace(/_/g, "\\_").replace(/\s+/g, "_")
}

function simple(value: string): boolean {
  return !/[\s,'"]/.test(value) || /^var\(--[a-z0-9-]+\)$/.test(value)
}

function bound(node: DesignNode, key: Bindable, fallback?: string): string | null {
  const token = node.bindings?.[key]
  if (token == null) return null
  const variable = boundVar(key, token)
  return fallback === undefined ? variable : `${variable.slice(0, -1)},${arb(fallback)})`
}

function jsString(value: string): string {
  return JSON.stringify(value)
}

function prop(name: string, value: string): string {
  return `${name}={${jsString(value)}}`
}

type Element = { classes: string[]; style: Record<string, string | number>; attrs: string[] }

function placeClasses(node: DesignNode, place: Place, element: Element) {
  const size = [`w-[${px(node.width)}]`, `h-[${px(node.height)}]`]
  if (place === "root") element.classes.push("relative", ...size)
  else if (place === "absolute") element.classes.push("absolute", `left-[${px(node.x)}]`, `top-[${px(node.y)}]`, ...size)
  else if (place === "flex") element.classes.push("relative", "shrink-0", ...size)
  else if (place === "grid") {
    element.classes.push("relative", "min-w-0", `h-[${px(node.height)}]`)
    if ((node.gridItem?.colSpan ?? 1) > 1) element.classes.push(`col-span-${String(node.gridItem?.colSpan)}`)
    if ((node.gridItem?.rowSpan ?? 1) > 1) element.classes.push(`row-span-${String(node.gridItem?.rowSpan)}`)
  } else element.classes.push("absolute", `left-[${px(place.x)}]`, `top-[${px(place.y)}]`, `w-[${px(place.width)}]`, `h-[${px(node.height)}]`)
}

function color(prefix: string, value: string, element: Element, styleKey: string) {
  if (simple(value)) element.classes.push(`${prefix}-[${arb(value)}]`)
  else element.style[styleKey] = value
}

function layoutClasses(node: DesignNode, element: Element) {
  const layout = node.layout
  if (layout === null) return
  const mode = layout.mode ?? "flex"
  const gap = bound(node, "gap", px(layout.gap)) ?? px(layout.gap)
  const padding = bound(node, "padding", px(layout.padding[0]))
  if (padding !== null) element.classes.push(`p-[${padding}]`)
  else if (layout.padding.some((side) => side !== 0)) element.classes.push(`p-[${layout.padding.map(px).join("_")}]`)
  if (mode === "masonry") return
  if (mode === "grid") {
    const track = (value: string | null | undefined) => {
      const trimmed = value?.trim() ?? ""
      return /^\d+$/.test(trimmed) ? `repeat(${trimmed},minmax(0,1fr))` : arb(trimmed)
    }
    element.classes.push("grid", "content-start")
    if (layout.columns != null && layout.columns.trim() !== "") element.classes.push(`grid-cols-[${track(layout.columns)}]`)
    if (layout.rows != null && layout.rows.trim() !== "") element.classes.push(`grid-rows-[${track(layout.rows)}]`)
    if (layout.autoFlow === "column") element.classes.push("grid-flow-col")
    if (layout.autoFlow === "dense") element.classes.push("grid-flow-row-dense")
  } else {
    element.classes.push("flex", layout.direction === "column" ? "flex-col" : "flex-row", ALIGN[layout.align], JUSTIFY[layout.justify])
    if (layout.wrap) element.classes.push("flex-wrap")
  }
  const rowGap = bound(node, "rowGap", px(layout.rowGap ?? layout.gap)) ?? (layout.rowGap == null ? null : px(layout.rowGap))
  const columnGap = bound(node, "columnGap", px(layout.columnGap ?? layout.gap)) ?? (layout.columnGap == null ? null : px(layout.columnGap))
  if (rowGap === null && columnGap === null) element.classes.push(`gap-[${gap}]`)
  else element.classes.push(`gap-x-[${columnGap ?? gap}]`, `gap-y-[${rowGap ?? gap}]`)
}

function styleClasses(node: DesignNode, element: Element) {
  const style = node.style
  const boxy = node.kind !== "text" && node.kind !== "line" && node.kind !== "vector"
  if (boxy && style.fill !== null) color("bg", style.fill, element, "background")
  const radius = bound(node, "radius", px(style.radius))
  if (radius !== null) element.classes.push(`rounded-[${radius}]`)
  else if (style.corners != null) {
    const [tl, tr, br, bl] = style.corners
    element.classes.push(`rounded-tl-[${px(tl)}]`, `rounded-tr-[${px(tr)}]`, `rounded-br-[${px(br)}]`, `rounded-bl-[${px(bl)}]`)
  } else if (style.radius > 0) element.classes.push(node.kind === "ellipse" ? "rounded-full" : `rounded-[${px(style.radius)}]`)
  if (node.kind === "ellipse" && radius === null && style.corners == null && style.radius <= 0) element.classes.push("rounded-full")
  if (style.stroke !== null && boxy) {
    const kind = style.stroke.style ?? "solid"
    if (kind === "solid") {
      element.classes.push(`ring-[${px(style.stroke.width)}]`, "ring-inset")
      color("ring", style.stroke.color, element, "--tw-ring-color")
    } else {
      element.classes.push(`border-[${px(style.stroke.width)}]`, kind === "dashed" ? "border-dashed" : "border-dotted")
      color("border", style.stroke.color, element, "borderColor")
    }
  }
  if (style.opacity !== 1) element.classes.push(`opacity-[${num(style.opacity)}]`)
  const shadowToken = bound(node, "shadow")
  if (shadowToken !== null) element.classes.push(`shadow-[${shadowToken}]`)
  else if ((style.shadows ?? []).length > 0) element.style.boxShadow = (style.shadows ?? []).map((shadow) => `${shadow.inset ? "inset " : ""}${px(shadow.x)} ${px(shadow.y)} ${px(shadow.blur)} ${px(shadow.spread)} ${shadow.color}`).join(", ")
  if ((style.blur ?? 0) > 0) element.classes.push(`blur-[${px(style.blur ?? 0)}]`)
  if ((style.backdropBlur ?? 0) > 0) element.classes.push(`backdrop-blur-[${px(style.backdropBlur ?? 0)}]`)
  if (style.blendMode != null && style.blendMode !== "normal") element.classes.push(BLEND[style.blendMode])
  if (node.frame?.clip === true || node.kind === "image") element.classes.push("overflow-hidden")
}

function textClasses(node: DesignNode, element: Element) {
  const text = node.text
  if (text === null) return
  const unit = (value: number, suffix: string | null | undefined) => `${num(value)}${suffix ?? "px"}`
  const size = unit(text.fontSize, text.fontSizeUnit)
  const plainLineHeight = text.lineHeightUnit == null || text.lineHeightUnit === "" ? num(text.lineHeight) : unit(text.lineHeight, text.lineHeightUnit)
  element.classes.push(`text-[${bound(node, "fontSize", size) ?? size}]`)
  element.classes.push(`font-[${bound(node, "fontWeight", String(text.fontWeight)) ?? String(text.fontWeight)}]`)
  const lineHeight = bound(node, "lineHeight", plainLineHeight) ?? plainLineHeight
  element.classes.push(`leading-[${lineHeight}]`)
  if (text.letterSpacing != null || node.bindings?.letterSpacing != null) element.classes.push(`tracking-[${bound(node, "letterSpacing") ?? unit(text.letterSpacing ?? 0, text.letterSpacingUnit)}]`)
  const family = node.bindings?.fontFamily == null ? (text.fontFamily ?? null) : `var(${fontVar(node.bindings.fontFamily, "family")})`
  if (family !== null) element.style.fontFamily = family
  element.classes.push(`text-${text.align}`, "whitespace-pre-wrap", "break-words")
  if (text.transform != null && text.transform !== "none") element.classes.push(text.transform === "capitalize" ? "capitalize" : text.transform)
  if (text.decoration === "underline") element.classes.push("underline")
  if (text.decoration === "line-through") element.classes.push("line-through")
  const fill = node.style.fill
  if (fill !== null && /gradient\(/.test(fill)) {
    element.style.background = fill
    element.classes.push("bg-clip-text", "text-transparent")
  } else if (fill !== null) color("text", fill, element, "color")
}

function attrs(element: Element, extra: string[] = []): string {
  const parts = [...extra, ...element.attrs]
  const classes = element.classes.filter((value) => value !== "")
  if (classes.length > 0) parts.push(`className="${classes.join(" ")}"`)
  const entries = Object.entries(element.style)
  if (entries.length > 0) parts.push(`style={{ ${entries.map(([key, value]) => `${/^[a-zA-Z]+$/.test(key) ? key : jsString(key)}: ${typeof value === "number" ? String(value) : jsString(value)}`).join(", ")} }}`)
  return parts.length === 0 ? "" : " " + parts.join(" ")
}

class Writer {
  lines: string[] = []
  line(depth: number, text: string) {
    this.lines.push("  ".repeat(depth) + text)
  }
}

function childPlaces(node: DesignNode, kids: readonly DesignNode[]): Place[] {
  const layout = node.layout
  if (layout === null) return kids.map(() => "absolute")
  const mode = layout.mode ?? "flex"
  if (mode !== "masonry") return kids.map(() => mode)
  const placed = masonry(node.width, layout.padding, masonryColumns(layout.columns), layout.columnGap ?? layout.gap, layout.rowGap ?? layout.gap, kids.map((kid) => kid.height))
  return kids.map((_, at) => {
    const position = placed.positions[at]
    return position === undefined ? "absolute" : { ...position, width: placed.columnWidth }
  })
}

function emit(writer: Writer, node: DesignNode, index: PageIndex, place: Place, depth: number, context: CodegenContext, instances: number) {
  if (!node.visible) return
  const element: Element = { classes: [], style: {}, attrs: [prop("data-name", node.name)] }
  placeClasses(node, place, element)
  styleClasses(node, element)
  layoutClasses(node, element)
  textClasses(node, element)
  if (node.shader?.enabled === true) {
    const fallback = shaderFallback(node.shader)
    if (typeof fallback.background === "string") element.style.background = fallback.background
    element.attrs.push(prop("data-shader", node.shader.preset))
  }
  const kids = node.kind === "instance" ? [] : childrenOf(index, node.id).filter((kid) => kid.visible)
  const places = childPlaces(node, kids)
  const open = (tag: string, extra: string[] = []) => `<${tag}${attrs(element, extra)}`
  if (node.kind === "text" && node.text !== null) {
    writer.line(depth, `${open("p")}>{${jsString(node.text.content)}}</p>`)
    return
  }
  if (node.kind === "image") {
    writer.line(depth, `${open("img", [prop("alt", node.name), prop("src", `/design-assets/${node.asset === null ? "missing" : context.assetName(node.asset)}`)])} />`)
    return
  }
  if ((node.kind === "vector" && node.vector != null) || node.kind === "line") {
    const stroke = node.style.stroke
    const viewBox = node.vector == null ? `0 0 ${num(node.width)} ${num(node.height)}` : `0 0 ${num(Math.max(1, node.vector.viewBox.width))} ${num(Math.max(1, node.vector.viewBox.height))}`
    writer.line(depth, `${open("svg", [`viewBox="${viewBox}"`, 'preserveAspectRatio="none"', "overflow=\"visible\""])}>`)
    if (node.vector != null) {
      const vector = node.vector
      const parts = [prop("d", pathsToD(vector.paths)), prop("fill", node.style.fill ?? "none"), `fillRule="${vector.fillRule}"`, prop("stroke", stroke?.color ?? "none"), `strokeWidth={${num(stroke?.width ?? 0)}}`, `strokeLinecap="${vector.strokeLinecap}"`, `strokeLinejoin="${vector.strokeLinejoin}"`]
      if (vector.strokeDasharray != null) parts.push(prop("strokeDasharray", vector.strokeDasharray))
      writer.line(depth + 1, `<path ${parts.join(" ")} />`)
    } else writer.line(depth + 1, `<line x1={0} y1={0} x2={${num(node.width)}} y2={${num(node.height)}} ${prop("stroke", stroke?.color ?? node.style.fill ?? "currentColor")} strokeWidth={${num(stroke?.width ?? 2)}} strokeLinecap="round" />`)
    writer.line(depth, "</svg>")
    return
  }
  if (node.kind === "code" && node.code !== null) {
    if (node.code.language === "html") writer.line(depth, `${open("div", [`dangerouslySetInnerHTML={{ __html: ${jsString(node.code.source)} }}`])} />`)
    else {
      writer.line(depth, `${open("div")}>`)
      for (const line of node.code.source.split("\n")) writer.line(depth + 1, line)
      writer.line(depth, "</div>")
    }
    return
  }
  const item = node.kind === "instance" ? context.library.find((candidate) => candidate.id === node.component) : undefined
  const itemIndex = item === undefined || instances >= MAX_INSTANCE_DEPTH ? null : indexNodes(item.nodes)
  const itemRoots = itemIndex === null ? [] : childrenOf(itemIndex, null)
  if (kids.length === 0 && itemRoots.length === 0) {
    writer.line(depth, `${open("div")} />`)
    return
  }
  writer.line(depth, `${open("div")}>`)
  kids.forEach((kid, at) => {
    emit(writer, kid, index, places[at] ?? "absolute", depth + 1, context, instances)
  })
  if (itemIndex !== null) for (const root of itemRoots) emit(writer, root, itemIndex, "absolute", depth + 1, context, instances + 1)
  writer.line(depth, "</div>")
}

export function rootsJsx(nodes: readonly DesignNode[], rootIds: readonly string[], context: CodegenContext, depth = 2): string {
  const index = indexNodes(nodes)
  const roots = rootIds.map((id) => index.byId.get(id)).filter((node): node is DesignNode => node !== undefined && node.visible)
  const writer = new Writer()
  if (roots.length === 1 && roots[0] !== undefined) {
    emit(writer, { ...roots[0], x: 0, y: 0 }, index, "root", depth, context, 0)
    return writer.lines.join("\n")
  }
  if (roots.length === 0) {
    writer.line(depth, '<div className="relative" />')
    return writer.lines.join("\n")
  }
  const minX = Math.min(...roots.map((node) => node.x))
  const minY = Math.min(...roots.map((node) => node.y))
  const width = Math.max(...roots.map((node) => node.x + node.width)) - minX
  const height = Math.max(...roots.map((node) => node.y + node.height)) - minY
  writer.line(depth, `<div className="relative w-[${px(width)}] h-[${px(height)}]">`)
  for (const root of roots) emit(writer, { ...root, x: root.x - minX, y: root.y - minY }, index, "absolute", depth + 1, context, 0)
  writer.line(depth, "</div>")
  return writer.lines.join("\n")
}

export function componentSource(name: string, nodes: readonly DesignNode[], rootIds: readonly string[], context: CodegenContext, cssImport: string | null = "./design-tokens.css"): string {
  const header = cssImport === null ? "" : `import ${jsString(cssImport)}\n\n`
  return `${header}export default function ${componentName(name)}() {\n  return (\n${rootsJsx(nodes, rootIds, context, 2)}\n  )\n}\n`
}

export function pageSource(name: string, nodes: readonly DesignNode[], context: CodegenContext): string {
  const index = indexNodes(nodes)
  return componentSource(name, nodes, childrenOf(index, null).filter((node) => node.visible).map((node) => node.id), context)
}

export function tokensCss(tokens: DesignTokens): string {
  const lines = [":root {"]
  for (const [name, value] of Object.entries(tokens.colors)) lines.push(`  ${tokenVar("colors", name)}: ${value};`)
  for (const [name, value] of Object.entries(tokens.spacing)) lines.push(`  ${tokenVar("spacing", name)}: ${px(value)};`)
  for (const [name, value] of Object.entries(tokens.radii)) lines.push(`  ${tokenVar("radii", name)}: ${px(value)};`)
  for (const [name, value] of Object.entries(tokens.shadows)) lines.push(`  ${tokenVar("shadows", name)}: ${value};`)
  for (const [name, value] of Object.entries(tokens.typography)) {
    lines.push(`  ${fontVar(name, "family")}: ${value.family};`, `  ${fontVar(name, "size")}: ${px(value.size)};`, `  ${fontVar(name, "weight")}: ${String(value.weight)};`, `  ${fontVar(name, "line-height")}: ${num(value.lineHeight)};`)
  }
  lines.push("}")
  return lines.join("\n") + "\n"
}
