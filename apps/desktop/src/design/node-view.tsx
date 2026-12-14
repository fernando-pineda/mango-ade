import { RiImageLine } from "@remixicon/react"
import { createContext, lazy, memo, Suspense, use, useId, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react"

import { cx } from "@/utils/cx"

import { RiCodeSSlashLine } from "./icons"
import { useAssetUrl } from "./asset-url"
import { codeDocument, codeRuntime, cssVariables, frameKey, FRAME_SHELL, frameSource, registerCodeFrame, themeVariables } from "./code-frames"
import { firstStopColor, parseGradient } from "./gradient"
import { useLiveSlot } from "./live-slots"
import { masonry, masonryColumns } from "./masonry"
import { shaderFallback } from "./shader-presets"
import { commit, designStore, setEditing } from "./store"
import { sanitizeSvg } from "./svg-inline"
import { boundVar, tokenStyle } from "./tokens"
import { childrenOf, indexNodes, type PageIndex } from "./tree"
import type { AutoLayout, Bindable, DesignNode, TextProps } from "./types"
import { pathsToD } from "./vector-math"

const ShaderView = lazy(() => import("./shader-view"))

export const CodeInteraction = createContext(false)

const JUSTIFY: Record<AutoLayout["justify"], CSSProperties["justifyContent"]> = { start: "flex-start", center: "center", end: "flex-end", space_between: "space-between" }
const ALIGN: Record<AutoLayout["align"], CSSProperties["alignItems"]> = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" }

export type Slot = "flex" | "grid" | { x: number; y: number; width: number } | null

const BLOCK_FILL = new Set(["text", "line", "vector"])

function px(value: number): string {
  return `${String(value)}px`
}

function bound(node: DesignNode, key: Bindable, fallback: string): string {
  const token = node.bindings?.[key]
  return token == null ? fallback : `${boundVar(key, token).slice(0, -1)}, ${fallback})`
}

function track(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? ""
  if (trimmed === "") return fallback
  return /^\d+$/.test(trimmed) ? `repeat(${trimmed}, minmax(0, 1fr))` : trimmed
}

function boxShadow(node: DesignNode): string | undefined {
  const layers: string[] = []
  const shadowToken = node.bindings?.shadow
  if (shadowToken != null) layers.push(boundVar("shadow", shadowToken))
  else for (const shadow of node.style.shadows ?? []) layers.push(`${shadow.inset ? "inset " : ""}${px(shadow.x)} ${px(shadow.y)} ${px(shadow.blur)} ${px(shadow.spread)} ${shadow.color}`)
  const stroke = node.style.stroke
  if (stroke !== null && (stroke.style ?? "solid") === "solid" && node.kind !== "line" && node.kind !== "vector") layers.push(`inset 0 0 0 ${px(stroke.width)} ${stroke.color}`)
  return layers.length === 0 ? undefined : layers.join(", ")
}

function unit(value: number, suffix: string | null | undefined): string {
  return `${String(value)}${suffix ?? "px"}`
}

function textStyle(node: DesignNode, text: TextProps, style: CSSProperties) {
  const fill = node.style.fill
  const gradient = parseGradient(fill) !== null
  if (gradient && fill !== null) {
    style.background = fill
    style.backgroundClip = "text"
    style.WebkitBackgroundClip = "text"
    style.color = "transparent"
  } else style.color = fill ?? "var(--color-text-primary)"
  style.fontSize = bound(node, "fontSize", unit(text.fontSize, text.fontSizeUnit))
  style.fontWeight = node.bindings?.fontWeight == null ? text.fontWeight : bound(node, "fontWeight", String(text.fontWeight))
  style.lineHeight = bound(node, "lineHeight", text.lineHeightUnit == null || text.lineHeightUnit === "" ? String(text.lineHeight) : unit(text.lineHeight, text.lineHeightUnit))
  if (text.letterSpacing != null || node.bindings?.letterSpacing != null) style.letterSpacing = bound(node, "letterSpacing", unit(text.letterSpacing ?? 0, text.letterSpacingUnit))
  if (text.fontFamily != null || node.bindings?.fontFamily != null) style.fontFamily = bound(node, "fontFamily", text.fontFamily ?? "inherit")
  if (text.transform != null && text.transform !== "none") style.textTransform = text.transform
  if (text.decoration != null && text.decoration !== "none") style.textDecoration = text.decoration
  style.textAlign = text.align
  style.whiteSpace = "pre-wrap"
  style.overflowWrap = "anywhere"
}

export function hasEffects(node: DesignNode): boolean {
  return (node.style.blur ?? 0) > 0 || (node.style.backdropBlur ?? 0) > 0 || (node.style.blendMode != null && node.style.blendMode !== "normal")
}

export function nodeStyle(node: DesignNode, slot: Slot): CSSProperties {
  const style: CSSProperties =
    slot === "flex"
      ? { position: "relative", flexShrink: 0, width: node.width, height: node.height }
      : slot === "grid"
        ? { position: "relative", minWidth: 0, height: node.height, gridColumn: `span ${String(node.gridItem?.colSpan ?? 1)}`, gridRow: `span ${String(node.gridItem?.rowSpan ?? 1)}` }
        : slot === null
          ? { position: "absolute", left: node.x, top: node.y, width: node.width, height: node.height }
          : { position: "absolute", left: slot.x, top: slot.y, width: slot.width, height: node.height }
  if (!node.visible) style.display = "none"
  if (node.style.opacity !== 1) style.opacity = node.style.opacity
  if (node.style.fill !== null && !BLOCK_FILL.has(node.kind)) style.background = node.style.fill
  const shadow = boxShadow(node)
  if (shadow !== undefined) style.boxShadow = shadow
  const stroke = node.style.stroke
  if (stroke !== null && stroke.style != null && stroke.style !== "solid" && node.kind !== "line" && node.kind !== "vector") {
    style.outline = `${px(stroke.width)} ${stroke.style} ${stroke.color}`
    style.outlineOffset = px(-stroke.width)
  }
  const corners = node.style.corners
  if (node.kind === "ellipse") style.borderRadius = "50%"
  else if (node.bindings?.radius != null) style.borderRadius = bound(node, "radius", px(node.style.radius))
  else if (corners != null) style.borderRadius = corners.map(px).join(" ")
  else if (node.style.radius > 0) style.borderRadius = node.style.radius
  if ((node.style.blur ?? 0) > 0) style.filter = `blur(${px(node.style.blur ?? 0)})`
  if ((node.style.backdropBlur ?? 0) > 0) {
    style.backdropFilter = `blur(${px(node.style.backdropBlur ?? 0)})`
    style.WebkitBackdropFilter = style.backdropFilter
  }
  if (node.style.blendMode != null && node.style.blendMode !== "normal") style.mixBlendMode = node.style.blendMode
  if (node.frame?.clip === true || node.kind === "instance" || node.kind === "image" || node.kind === "code") style.overflow = "hidden"
  const layout = node.layout
  if (layout !== null) {
    const mode = layout.mode ?? "flex"
    const gap = bound(node, "gap", px(layout.gap))
    style.padding = node.bindings?.padding != null ? bound(node, "padding", px(layout.padding[0])) : layout.padding.map(px).join(" ")
    if (mode === "masonry") {
      if (style.overflow === undefined) style.overflow = "visible"
    } else {
      style.display = node.visible ? mode : "none"
      style.rowGap = layout.rowGap == null ? gap : bound(node, "rowGap", px(layout.rowGap))
      style.columnGap = layout.columnGap == null ? gap : bound(node, "columnGap", px(layout.columnGap))
      style.alignItems = ALIGN[layout.align]
      style.justifyContent = JUSTIFY[layout.justify]
    }
    if (mode === "flex") {
      style.flexDirection = layout.direction
      style.flexWrap = layout.wrap ? "wrap" : "nowrap"
    } else if (mode === "grid") {
      style.gridTemplateColumns = track(layout.columns, "repeat(2, minmax(0, 1fr))")
      style.gridTemplateRows = track(layout.rows, "none")
      style.gridAutoFlow = layout.autoFlow === "dense" ? "row dense" : (layout.autoFlow ?? "row")
      style.alignContent = "start"
    }
  }
  if (node.text !== null) textStyle(node, node.text, style)
  return style
}

function TextContent({ node, page }: { node: DesignNode; page: number | null }) {
  const editing = designStore.use((state) => state.editing === node.id && page !== null)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!editing || element === null || document.activeElement === element) return
    element.textContent = node.text?.content ?? ""
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, [editing, node.text?.content])
  if (!editing || page === null) return <>{node.text?.content}</>
  const finish = (save: boolean) => {
    const element = ref.current
    setEditing(null)
    if (!save || element === null || node.text === null) return
    const content = element.innerText.replace(/\n$/, "")
    const height = Math.max(node.height, Math.ceil(element.scrollHeight))
    if (content !== node.text.content || height !== node.height) commit(page, [{ op: "update", id: node.id, set: { text: { content }, height } }])
  }
  return (
    <div
      ref={ref}
      contentEditable="plaintext-only"
      className="min-h-full outline-none"
      data-text-editor=""
      suppressContentEditableWarning
      onBlur={() => {
        finish(true)
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) finish(true)
      }}
      onPointerDown={(event) => {
        event.stopPropagation()
      }}
    />
  )
}

function CodeFrame({ node, source }: { node: DesignNode; source: string }) {
  const interactive = use(CodeInteraction)
  const dark = designStore.use((state) => state.project?.settings.theme === "dark")
  const tokens = designStore.use((state) => state.project?.settings.tokens)
  const html = useMemo(() => codeDocument(source, { dark, vars: themeVariables(dark) + cssVariables(tokens === undefined ? undefined : tokenStyle(tokens)) }, codeRuntime()), [source, dark, tokens])
  return <CodeIframe key={frameKey(html)} dark={dark} html={html} interactive={interactive} title={node.name} />
}

function CodeIframe({ html, dark, interactive, title }: { html: string; dark: boolean; interactive: boolean; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const target = ref.current?.contentWindow
    if (target == null) return
    return registerCodeFrame(target, html)
  }, [html])
  const src = frameSource()
  return (
    <iframe
      ref={ref}
      className={cx("size-full border-0 bg-transparent", interactive ? "pointer-events-auto" : "pointer-events-none")}
      data-code-frame=""
      sandbox="allow-scripts"
      src={src ?? undefined}
      srcDoc={src === null ? FRAME_SHELL : undefined}
      style={{ colorScheme: dark ? "dark" : "light" }}
      tabIndex={interactive ? 0 : -1}
      title={title}
    />
  )
}

function CodeContent({ node, live, page }: { node: DesignNode; live: boolean; page: number | null }) {
  const interactive = use(CodeInteraction)
  const prefix = "svg" + useId().replace(/[^A-Za-z0-9_-]/g, "")
  const source = node.code?.source ?? ""
  const html = node.code?.language === "html"
  const svg = useMemo(() => (html ? sanitizeSvg(source, prefix) : null), [html, source, prefix])
  const granted = useLiveSlot(node.id, live && html && svg === null, page)
  if (node.code === null) return null
  if (svg !== null) {
    return (
      <div
        ref={(element) => {
          if (!interactive) element?.querySelector("svg")?.pauseAnimations()
        }}
        className="pointer-events-none size-full [contain:strict]"
        dangerouslySetInnerHTML={{ __html: svg }}
        data-code-svg=""
      />
    )
  }
  if (html) return granted ? <CodeFrame node={node} source={source} /> : <div aria-hidden className="size-full bg-background-secondary-default" data-code-pending="" />
  return (
    <div className="flex size-full flex-col gap-1 overflow-hidden bg-[#0f1115] p-3 font-mono text-[12px] leading-[1.45] text-[#d6dae4]">
      <span className="flex items-center gap-1 text-[#8b93a7]">
        <RiCodeSSlashLine aria-hidden size={14} />
        {node.code.language.toUpperCase()}
      </span>
      <pre className="m-0 whitespace-pre-wrap break-all">{node.code.source.slice(0, 2000)}</pre>
    </div>
  )
}

function ImageContent({ node }: { node: DesignNode }) {
  const place = designStore.use((state) => state.place)
  const project = designStore.use((state) => state.project?.id ?? null)
  const url = useAssetUrl(place, project, node.asset)
  if (url === null) {
    return (
      <div className="flex size-full items-center justify-center bg-background-tertiary-default text-foreground-icon-tertiary">
        <RiImageLine aria-hidden size={24} />
      </div>
    )
  }
  return <img alt={node.name} className="pointer-events-none size-full object-cover select-none" draggable={false} src={url} />
}

const MAX_INSTANCE_DEPTH = 4
const InstanceDepth = createContext(0)

function InstanceContent({ node, live }: { node: DesignNode; live: boolean }) {
  const depth = use(InstanceDepth)
  const item = designStore.use((state) => state.library.find((candidate) => candidate.id === node.component))
  const index = useMemo(() => (item === undefined ? null : indexNodes(item.nodes)), [item])
  if (index === null || depth >= MAX_INSTANCE_DEPTH) {
    return (
      <div className="flex size-full items-center justify-center bg-background-tertiary-default text-caption-1-regular text-text-tertiary">
        {index === null ? "Missing component" : "Component nested too deep"}
      </div>
    )
  }
  return (
    <InstanceDepth value={depth + 1}>
      {childrenOf(index, null).map((child) => (
        <NodeView key={child.id} index={index} live={live} node={child} page={null} slot={null} />
      ))}
    </InstanceDepth>
  )
}

function LineContent({ node }: { node: DesignNode }) {
  const color = node.style.stroke?.color ?? firstStopColor(node.style.fill) ?? node.style.fill ?? "var(--color-text-primary)"
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-visible" height="100%" width="100%">
      <line stroke={color} strokeLinecap="round" strokeWidth={node.style.stroke?.width ?? 2} x1={0} x2={node.width} y1={0} y2={node.height} />
    </svg>
  )
}

function svgGradient(id: string, fill: string) {
  const gradient = parseGradient(fill)
  if (gradient === null) return null
  const stops = gradient.stops.map((stop, at) => <stop key={at} offset={`${String(stop.at)}%`} stopColor={stop.color} />)
  if (gradient.type === "radial") return <radialGradient id={id}>{stops}</radialGradient>
  const radians = ((gradient.angle - 90) * Math.PI) / 180
  const dx = Math.cos(radians) / 2
  const dy = Math.sin(radians) / 2
  return (
    <linearGradient id={id} x1={0.5 - dx} x2={0.5 + dx} y1={0.5 - dy} y2={0.5 + dy}>
      {stops}
    </linearGradient>
  )
}

function dashes(node: DesignNode): string | undefined {
  const stroke = node.style.stroke
  if (stroke?.style === "dashed") return `${String(stroke.width * 3)} ${String(stroke.width * 2)}`
  if (stroke?.style === "dotted") return `0 ${String(stroke.width * 2)}`
  return node.vector?.strokeDasharray ?? undefined
}

function VectorContent({ node }: { node: DesignNode }) {
  const vector = node.vector
  const d = useMemo(() => (vector == null ? "" : pathsToD(vector.paths)), [vector])
  const gradientId = "vg-" + useId().replace(/[^A-Za-z0-9_-]/g, "")
  if (vector == null) return null
  const fill = node.style.fill
  const gradient = fill === null ? null : svgGradient(gradientId, fill)
  const draws = node.motion?.svgDraw != null
  const stroke = node.style.stroke
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" preserveAspectRatio="none" viewBox={`0 0 ${String(Math.max(1, vector.viewBox.width))} ${String(Math.max(1, vector.viewBox.height))}`}>
      {gradient === null ? null : <defs>{gradient}</defs>}
      <path
        d={d}
        data-vector-path=""
        fill={fill === null ? "none" : gradient === null ? fill : `url(#${gradientId})`}
        fillRule={vector.fillRule}
        pathLength={draws ? 1 : undefined}
        stroke={stroke?.color ?? "none"}
        strokeDasharray={draws ? "1 1" : dashes(node)}
        strokeDashoffset={draws ? undefined : (vector.strokeDashoffset ?? undefined)}
        strokeLinecap={stroke?.style === "dotted" ? "round" : vector.strokeLinecap}
        strokeLinejoin={vector.strokeLinejoin}
        strokeWidth={stroke?.width ?? 0}
      />
    </svg>
  )
}

function ShaderContent({ node, live, page }: { node: DesignNode; live: boolean; page: number | null }) {
  const shader = node.shader
  if (shader == null || !shader.enabled) return null
  const fallback = <div aria-hidden className="pointer-events-none absolute inset-0" data-shader-fallback="" style={shaderFallback(shader)} />
  if (!live) return fallback
  return (
    <Suspense fallback={fallback}>
      <ShaderView node={node} page={page} shader={shader} />
    </Suspense>
  )
}

function childSlots(node: DesignNode, kids: readonly DesignNode[]): Slot[] {
  const layout = node.layout
  if (layout === null) return kids.map(() => null)
  const mode = layout.mode ?? "flex"
  if (mode !== "masonry") return kids.map(() => mode)
  const visible = kids.filter((kid) => kid.visible)
  const placed = masonry(node.width, layout.padding, masonryColumns(layout.columns), layout.columnGap ?? layout.gap, layout.rowGap ?? layout.gap, visible.map((kid) => kid.height))
  const byId = new Map(visible.map((kid, at) => [kid.id, placed.positions[at]]))
  return kids.map((kid) => {
    const position = byId.get(kid.id)
    return position === undefined ? null : { ...position, width: placed.columnWidth }
  })
}

export const NodeView = memo(function NodeView({ node, index, slot, live, page }: { node: DesignNode; index: PageIndex; slot: Slot; live: boolean; page: number | null }) {
  const kids = childrenOf(index, node.id)
  const slots = useMemo(() => childSlots(node, kids), [node, kids])
  const content =
    node.kind === "text" ? (
      <TextContent node={node} page={page} />
    ) : node.kind === "code" ? (
      <CodeContent live={live} node={node} page={page} />
    ) : node.kind === "image" ? (
      <ImageContent node={node} />
    ) : node.kind === "instance" ? (
      <InstanceContent live={live} node={node} />
    ) : node.kind === "line" ? (
      <LineContent node={node} />
    ) : node.kind === "vector" ? (
      <VectorContent node={node} />
    ) : null
  return (
    <div data-fx={hasEffects(node) ? "" : undefined} data-kind={node.kind} data-motion-id={node.motion == null ? undefined : node.id} data-node-id={page === null ? undefined : node.id} style={nodeStyle(node, slot)}>
      <ShaderContent live={live} node={node} page={page} />
      {content}
      {kids.map((child, at) => (
        <NodeView key={child.id} index={index} live={live} node={child} page={page} slot={slots[at] ?? null} />
      ))}
    </div>
  )
})
