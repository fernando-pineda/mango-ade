export const NODE_KINDS = ["frame", "group", "rect", "ellipse", "line", "text", "code", "instance", "image"] as const
export const BREAKPOINTS = ["desktop", "tablet", "mobile", "custom"] as const

export type NodeKind = (typeof NODE_KINDS)[number]
export type Breakpoint = (typeof BREAKPOINTS)[number]
export type CanvasTheme = "light" | "dark"

export type Stroke = { color: string; width: number }
export type Style = { fill: string | null; stroke: Stroke | null; radius: number; opacity: number }
export type FrameProps = { breakpoint: Breakpoint; clip: boolean }
export type AutoLayout = {
  direction: "row" | "column"
  gap: number
  padding: [number, number, number, number]
  align: "start" | "center" | "end" | "stretch"
  justify: "start" | "center" | "end" | "space_between"
  wrap: boolean
}
export type TextProps = { content: string; fontSize: number; fontWeight: number; lineHeight: number; align: "left" | "center" | "right" }
export type CodeProps = { language: "html" | "jsx"; source: string }

export type DesignNode = {
  id: string
  parent: string | null
  name: string
  kind: NodeKind
  x: number
  y: number
  width: number
  height: number
  visible: boolean
  locked: boolean
  style: Style
  frame: FrameProps | null
  layout: AutoLayout | null
  text: TextProps | null
  code: CodeProps | null
  component: number | null
  asset: number | null
}

export type NodePatch = { [key: string]: unknown }

export type NodeOp =
  | { op: "insert"; node: DesignNode; index?: number | null }
  | { op: "update"; id: string; set: NodePatch }
  | { op: "delete"; id: string }
  | { op: "move"; id: string; parent: string | null; index: number }

export type Rect = { x: number; y: number; width: number; height: number }

export type ProjectSettings = { breakpoint: Breakpoint; theme: CanvasTheme; repo: { url: string; branch: string } | null }

export type Project = {
  id: number
  name: string
  description: string
  settings: ProjectSettings
  pageCount: number
  createdAtMs: number
  updatedAtMs: number
}

export type PageSummary = {
  id: number
  name: string
  position: number
  revision: number
  nodeCount: number
  bounds: Rect | null
  updatedAtMs: number
}

export type LibraryItem = { id: number; name: string; category: string; nodes: DesignNode[]; createdAtMs: number }
export type Asset = { id: number; name: string; mime: string; size: number; createdAtMs: number }
export type Version = { id: number; name: string; auto: boolean; pageCount: number; nodeCount: number; createdAtMs: number }

export const BREAKPOINT_SIZES: Record<Exclude<Breakpoint, "custom">, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
}

export function breakpointLabel(breakpoint: Breakpoint): string {
  return breakpoint === "desktop" ? "Desktop" : breakpoint === "tablet" ? "Tablet" : breakpoint === "mobile" ? "Mobile" : "Custom"
}
