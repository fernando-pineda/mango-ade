import { newNodeId } from "./ids"
import { BREAKPOINT_SIZES, type Breakpoint, type DesignNode, type NodeKind } from "./types"

export function breakpointSize(breakpoint: Breakpoint): { width: number; height: number } | null {
  return breakpoint === "custom" ? null : BREAKPOINT_SIZES[breakpoint]
}

export const DEFAULT_SIZES: Record<"rect" | "ellipse" | "text" | "code", { width: number; height: number }> = {
  rect: { width: 160, height: 120 },
  ellipse: { width: 120, height: 120 },
  text: { width: 240, height: 32 },
  code: { width: 480, height: 300 },
}

export const SAMPLE_HTML = '<div style="padding:24px;font-family:system-ui"><h2 style="margin:0 0 8px">Hello</h2><p style="margin:0;color:#555">Edit this HTML in the inspector.</p></div>'

export function newNode(kind: NodeKind, parent: string | null, rect: { x: number; y: number; width: number; height: number }, breakpoint: Breakpoint = "custom"): DesignNode {
  const name = kind === "rect" ? "Rectangle" : kind === "ellipse" ? "Ellipse" : kind === "text" ? "Text" : kind === "code" ? "Code" : kind === "frame" ? "Frame" : kind.charAt(0).toUpperCase() + kind.slice(1)
  return {
    id: newNodeId(),
    parent,
    name,
    kind,
    ...rect,
    visible: true,
    locked: false,
    style: {
      fill: kind === "frame" ? "#ffffff" : kind === "rect" || kind === "ellipse" ? "#d9dde5" : kind === "text" ? "var(--color-text-primary)" : null,
      stroke: null,
      radius: kind === "rect" ? 8 : 0,
      opacity: 1,
    },
    frame: kind === "frame" ? { breakpoint, clip: true } : null,
    layout: null,
    text: kind === "text" ? { content: "Text", fontSize: 20, fontWeight: 500, lineHeight: 1.3, align: "left" } : null,
    code: kind === "code" ? { language: "html", source: SAMPLE_HTML } : null,
    component: null,
    asset: null,
  }
}
