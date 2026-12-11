export const NODE_KINDS = ["frame", "group", "rect", "ellipse", "line", "text", "code", "instance", "image", "vector"] as const
export const BREAKPOINTS = ["desktop", "tablet", "mobile", "custom"] as const

export type NodeKind = (typeof NODE_KINDS)[number]
export type Breakpoint = (typeof BREAKPOINTS)[number]
export type CanvasTheme = "light" | "dark"

export const BLEND_MODES = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "difference"] as const
export const FONT_UNITS = ["px", "rem", "em", "%", "ch"] as const
export const LINE_HEIGHT_UNITS = ["", "px", "em", "%"] as const
export const SHADER_PRESETS = ["glass", "liquid_glass", "aurora", "mesh_gradient", "grain", "custom"] as const
export const MOTION_PRESETS = ["fade_in", "slide_up", "slide_down", "pop_bouncy", "float", "pulse", "spin", "svg_draw", "glass_shimmer", "custom"] as const
export const MOTION_TRIGGERS = ["mount", "hover", "click", "loop"] as const
export const EASINGS = ["ease", "ease_in", "ease_out", "ease_in_out", "linear", "bouncy", "spring", "custom_bezier"] as const
export const BINDABLE = ["gap", "rowGap", "columnGap", "padding", "radius", "fontSize", "lineHeight", "letterSpacing", "fontFamily", "fontWeight", "shadow"] as const

export type BlendMode = (typeof BLEND_MODES)[number]
export type FontUnit = (typeof FONT_UNITS)[number]
export type LineHeightUnit = (typeof LINE_HEIGHT_UNITS)[number]
export type ShaderPreset = (typeof SHADER_PRESETS)[number]
export type MotionPreset = (typeof MOTION_PRESETS)[number]
export type MotionTrigger = (typeof MOTION_TRIGGERS)[number]
export type Easing = (typeof EASINGS)[number]
export type Bindable = (typeof BINDABLE)[number]
export type Pair = [number, number]

export type Stroke = { color: string; width: number; style?: "solid" | "dashed" | "dotted" | null }
export type Shadow = { x: number; y: number; blur: number; spread: number; color: string; inset: boolean }
export type Style = {
  fill: string | null
  stroke: Stroke | null
  radius: number
  opacity: number
  corners?: [number, number, number, number] | null
  shadows?: Shadow[] | null
  blur?: number | null
  backdropBlur?: number | null
  blendMode?: BlendMode | null
}
export type FrameProps = { breakpoint: Breakpoint; clip: boolean }
export type LayoutMode = "flex" | "grid" | "masonry"
export type AutoLayout = {
  mode?: LayoutMode | null
  direction: "row" | "column"
  gap: number
  padding: [number, number, number, number]
  align: "start" | "center" | "end" | "stretch"
  justify: "start" | "center" | "end" | "space_between"
  wrap: boolean
  rowGap?: number | null
  columnGap?: number | null
  columns?: string | null
  rows?: string | null
  autoFlow?: "row" | "column" | "dense" | null
}
export type TextProps = {
  content: string
  fontSize: number
  fontWeight: number
  lineHeight: number
  align: "left" | "center" | "right" | "justify"
  fontSizeUnit?: FontUnit | null
  lineHeightUnit?: LineHeightUnit | null
  letterSpacing?: number | null
  letterSpacingUnit?: FontUnit | null
  fontFamily?: string | null
  transform?: "none" | "uppercase" | "lowercase" | "capitalize" | null
  decoration?: "none" | "underline" | "line-through" | null
}
export type CodeProps = { language: "html" | "jsx"; source: string }
export type GridItem = { colSpan: number; rowSpan: number }
export type ShaderProps = {
  enabled: boolean
  preset: ShaderPreset
  refract: number
  depth: number
  chroma: number
  frost: number
  tint: string
  opacity: number
  speed: number
  fragmentSource?: string | null
  uniforms?: Record<string, number | null> | null
}
export type Point = { x: number; y: number }
export type PointType = "corner" | "smooth" | "symmetric"
export type VectorPoint = { x: number; y: number; inHandle?: Point | null; outHandle?: Point | null; pointType: PointType }
export type VectorPath = { id: string; closed: boolean; points: VectorPoint[] }
export type VectorProps = {
  viewBox: { width: number; height: number }
  paths: VectorPath[]
  fillRule: "nonzero" | "evenodd"
  strokeLinecap: "butt" | "round" | "square"
  strokeLinejoin: "miter" | "round" | "bevel"
  strokeDasharray?: string | null
  strokeDashoffset?: number | null
}
export type MotionSpec = {
  name: string
  preset: MotionPreset
  trigger: MotionTrigger
  durationMs: number
  delayMs: number
  iterations: number
  direction: "normal" | "reverse" | "alternate"
  easing: Easing
  overshoot: number
  cubicBezier?: [number, number, number, number] | null
  opacity?: Pair | null
  scale?: Pair | null
  translateX?: Pair | null
  translateY?: Pair | null
  rotate?: Pair | null
  svgDraw?: Pair | null
  blur?: Pair | null
}
export type TypographyToken = { family: string; size: number; weight: number; lineHeight: number }
export type DesignTokens = {
  colors: Record<string, string>
  spacing: Record<string, number>
  radii: Record<string, number>
  typography: Record<string, TypographyToken>
  shadows: Record<string, string>
}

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
  gridItem?: GridItem | null
  bindings?: Partial<Record<Bindable, string | null>> | null
  shader?: ShaderProps | null
  vector?: VectorProps | null
  motion?: MotionSpec | null
}

export type NodePatch = { [key: string]: unknown }

export type NodeOp =
  | { op: "insert"; node: DesignNode; index?: number | null }
  | { op: "update"; id: string; set: NodePatch }
  | { op: "delete"; id: string }
  | { op: "move"; id: string; parent: string | null; index: number }

export type Rect = { x: number; y: number; width: number; height: number }

export type CustomSkill = { id: string; name: string; body: string }
export type Skills = { enabled: string[]; custom: CustomSkill[] }

export type ProjectSettings = { breakpoint: Breakpoint; theme: CanvasTheme; repo: { url: string; branch: string } | null; tokens: DesignTokens; designSystem: string | null; skills: Skills }

export type RepoChange = { path: string; status: string; added: number; deleted: number }
export type RepoStatus = {
  path: string
  dir: string
  branch: string
  branches: string[]
  remoteBranches: string[]
  remote: string | null
  upstream: boolean
  ahead: number
  added: number
  deleted: number
  changes: RepoChange[]
}
export type RepoFile = { path: string; text: string }

export type Project = {
  id: number
  name: string
  description: string
  settings: ProjectSettings
  settingsRaw: string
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
