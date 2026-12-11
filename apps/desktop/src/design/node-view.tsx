import { RiImageLine } from "@remixicon/react"
import { createContext, memo, use, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react"

import { RiCodeSSlashLine } from "./icons"
import { useAssetUrl } from "./asset-url"
import { useLiveSlot } from "./live-slots"
import { commit, designStore, setEditing } from "./store"
import { childrenOf, indexNodes, type PageIndex } from "./tree"
import type { AutoLayout, DesignNode } from "./types"

const CODE_CSP = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:\">"

export function codeDocument(source: string): string {
  return `<!doctype html><html><head>${CODE_CSP}<style>html,body{margin:0;font-family:system-ui,sans-serif}</style></head><body>${source}</body></html>`
}

const JUSTIFY: Record<AutoLayout["justify"], CSSProperties["justifyContent"]> = { start: "flex-start", center: "center", end: "flex-end", space_between: "space-between" }
const ALIGN: Record<AutoLayout["align"], CSSProperties["alignItems"]> = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" }

export function nodeStyle(node: DesignNode, flexChild: boolean): CSSProperties {
  const style: CSSProperties = flexChild
    ? { position: "relative", flexShrink: 0, width: node.width, height: node.height }
    : { position: "absolute", left: node.x, top: node.y, width: node.width, height: node.height }
  if (!node.visible) style.display = "none"
  if (node.style.opacity !== 1) style.opacity = node.style.opacity
  if (node.style.fill !== null && node.kind !== "text" && node.kind !== "line") style.background = node.style.fill
  if (node.style.stroke !== null && node.kind !== "line") style.boxShadow = `inset 0 0 0 ${String(node.style.stroke.width)}px ${node.style.stroke.color}`
  if (node.kind === "ellipse") style.borderRadius = "50%"
  else if (node.style.radius > 0) style.borderRadius = node.style.radius
  if (node.frame?.clip === true || node.kind === "instance" || node.kind === "image" || node.kind === "code") style.overflow = "hidden"
  if (node.layout !== null) {
    style.display = node.visible ? "flex" : "none"
    style.flexDirection = node.layout.direction
    style.gap = node.layout.gap
    style.padding = node.layout.padding.map((value) => `${String(value)}px`).join(" ")
    style.alignItems = ALIGN[node.layout.align]
    style.justifyContent = JUSTIFY[node.layout.justify]
    style.flexWrap = node.layout.wrap ? "wrap" : "nowrap"
  }
  if (node.text !== null) {
    style.color = node.style.fill ?? "var(--color-text-primary)"
    style.fontSize = node.text.fontSize
    style.fontWeight = node.text.fontWeight
    style.lineHeight = node.text.lineHeight
    style.textAlign = node.text.align
    style.whiteSpace = "pre-wrap"
    style.overflowWrap = "anywhere"
  }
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

function CodeContent({ node, live }: { node: DesignNode; live: boolean }) {
  const html = node.code?.language === "html"
  const granted = useLiveSlot(node.id, live && html)
  if (node.code === null) return null
  if (html && granted) {
    return <iframe className="pointer-events-none size-full border-0 bg-white" sandbox="" srcDoc={codeDocument(node.code.source)} tabIndex={-1} title={node.name} />
  }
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
        <NodeView key={child.id} flexChild={false} index={index} live={live} node={child} page={null} />
      ))}
    </InstanceDepth>
  )
}

function LineContent({ node }: { node: DesignNode }) {
  const color = node.style.stroke?.color ?? node.style.fill ?? "var(--color-text-primary)"
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-visible" height="100%" width="100%">
      <line stroke={color} strokeLinecap="round" strokeWidth={node.style.stroke?.width ?? 2} x1={0} x2={node.width} y1={0} y2={node.height} />
    </svg>
  )
}

export const NodeView = memo(function NodeView({ node, index, flexChild, live, page }: { node: DesignNode; index: PageIndex; flexChild: boolean; live: boolean; page: number | null }) {
  const kids = childrenOf(index, node.id)
  const content =
    node.kind === "text" ? (
      <TextContent node={node} page={page} />
    ) : node.kind === "code" ? (
      <CodeContent live={live} node={node} />
    ) : node.kind === "image" ? (
      <ImageContent node={node} />
    ) : node.kind === "instance" ? (
      <InstanceContent live={live} node={node} />
    ) : node.kind === "line" ? (
      <LineContent node={node} />
    ) : null
  return (
    <div data-kind={node.kind} data-node-id={page === null ? undefined : node.id} style={nodeStyle(node, flexChild)}>
      {content}
      {kids.map((child) => (
        <NodeView key={child.id} flexChild={node.layout !== null} index={index} live={live} node={child} page={page} />
      ))}
    </div>
  )
})
