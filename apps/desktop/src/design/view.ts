import type { Branch, Journey, JourneyEdge, JourneyNode, Platform, Point, Rect, Screen, Theme, Variant } from "./types"

export type View = { width: number; height: number; nodes: JourneyNode[]; edges: JourneyEdge[]; regions: Region[] }
export type Region = { branch: Branch; rect: Rect; screens: number }

const PAD_X = 28
const PAD_TOP = 64
const PAD_BOTTOM = 28
const CORNER = 16
const CANVAS_PAD = 56
const BRANCH_PILL = 52

export function buildView(journey: Journey, expanded: ReadonlySet<string>): View {
  const open = journey.branches.filter((branch) => expanded.has(branch.id))
  const regions = open.map((branch): Region => {
    const minX = Math.min(...branch.nodes.map((node) => node.x))
    const minY = Math.min(...branch.nodes.map((node) => node.y))
    const maxX = Math.max(...branch.nodes.map((node) => node.x + node.width))
    const maxY = Math.max(...branch.nodes.map((node) => node.y + node.height))
    return {
      branch,
      rect: { x: minX - PAD_X, y: minY - PAD_TOP, width: maxX - minX + PAD_X * 2, height: maxY - minY + PAD_TOP + PAD_BOTTOM },
      screens: branch.nodes.filter((node) => node.kind === "screen").length,
    }
  })
  const nodes = [...journey.graph.nodes, ...open.flatMap((branch) => branch.nodes)]
  const edges = [...journey.graph.edges, ...open.flatMap((branch) => branch.edges)]
  const points = edges.flatMap((edge) => edge.points)
  return {
    width: CANVAS_PAD + Math.max(...nodes.map((node) => node.x + node.width), ...points.map(([x]) => x), ...regions.map(({ rect }) => rect.x + rect.width)),
    height: CANVAS_PAD + Math.max(...nodes.map((node) => node.y + node.height + BRANCH_PILL), ...points.map(([, y]) => y), ...regions.map(({ rect }) => rect.y + rect.height)),
    nodes,
    edges,
    regions,
  }
}

export function allNodes(journey: Journey): JourneyNode[] {
  return [...journey.graph.nodes, ...journey.branches.flatMap((branch) => branch.nodes)]
}

export function branchOf(journey: Journey, node: string): Branch | undefined {
  return journey.branches.find((branch) => branch.nodes.some((item) => item.id === node))
}

export function connectorPath(points: readonly Point[]): string {
  const [first] = points
  if (first === undefined) return ""
  let path = `M ${String(first[0])} ${String(first[1])}`
  for (let at = 1; at < points.length - 1; at += 1) {
    const [x, y] = points[at] as Point
    const [px, py] = points[at - 1] as Point
    const [nx, ny] = points[at + 1] as Point
    const incoming = Math.hypot(x - px, y - py)
    const outgoing = Math.hypot(nx - x, ny - y)
    const radius = Math.min(CORNER, incoming / 2, outgoing / 2)
    if (radius === 0) continue
    const entry = [x + ((px - x) * radius) / incoming, y + ((py - y) * radius) / incoming]
    const exit = [x + ((nx - x) * radius) / outgoing, y + ((ny - y) * radius) / outgoing]
    path += ` L ${entry.join(" ")} Q ${String(x)} ${String(y)} ${exit.join(" ")}`
  }
  const last = points.at(-1) as Point
  return `${path} L ${String(last[0])} ${String(last[1])}`
}

export function platformOf(screen: Screen, journey: Platform): Platform {
  return screen.platform ?? journey
}

export type Shown = { variant: Variant; theme: Theme; missing: boolean }

export function variantFor(screen: Screen, theme: Theme): Shown | null {
  const wanted = screen.variants[theme]
  if (wanted !== null) return { variant: wanted, theme, missing: false }
  const other: Theme = theme === "light" ? "dark" : "light"
  const fallback = screen.variants[other]
  return fallback === null ? null : { variant: fallback, theme: other, missing: true }
}

export function screenOf(journey: Journey, node: JourneyNode): Screen | undefined {
  return node.kind === "screen" && node.screen !== null ? journey.screens[node.screen] : undefined
}

export function normalizeRect(a: Point, b: Point): Rect {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]) }
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

export function framesIn(nodes: readonly JourneyNode[], area: Rect): string[] {
  return nodes.filter((node) => node.kind === "screen" && intersects(area, node)).map((node) => node.id)
}

export function boundsOf(nodes: readonly JourneyNode[]): Rect | null {
  if (nodes.length === 0) return null
  const minX = Math.min(...nodes.map((node) => node.x))
  const minY = Math.min(...nodes.map((node) => node.y))
  const maxX = Math.max(...nodes.map((node) => node.x + node.width))
  const maxY = Math.max(...nodes.map((node) => node.y + node.height))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
