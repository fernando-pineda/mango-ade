export type Theme = "light" | "dark"
export type Platform = "desktop-web" | "mobile"
export type NodeKind = "screen" | "decision" | "text"
export type Tone = "neutral" | "error"
export type Mode = "comment" | "select"

export type Point = readonly [number, number]
export type Rect = { x: number; y: number; width: number; height: number }

export type Variant = { assetId: string; mime: string; width: number; height: number; sha256: string }
export type Screen = { title: string; platform: Platform | null; historical: boolean; versionLabel: string | null; variants: { light: Variant | null; dark: Variant | null } }

export type JourneyNode = {
  id: string
  kind: NodeKind
  title: string
  subtitle: string | null
  x: number
  y: number
  width: number
  height: number
  state: string | null
  screen: string | null
}

export type JourneyEdge = { from: string; to: string; points: Point[]; label: string | null; labelAt: Point | null; tone: Tone }

export type Branch = {
  id: string
  from: string
  title: string
  action: string
  hotspot: readonly [number, number, number, number] | null
  bounds: Rect
  nodes: JourneyNode[]
  edges: JourneyEdge[]
}

export type Journey = {
  id: number
  title: string
  subtitle: string | null
  platform: Platform
  authorBotId: number | null
  authorPlace: string | null
  screens: Record<string, Screen>
  graph: { width: number; height: number; nodes: JourneyNode[]; edges: JourneyEdge[] }
  branches: Branch[]
  createdAtMs: number
  updatedAtMs: number
}

export type JourneySummary = {
  id: number
  title: string
  subtitle: string | null
  platform: Platform
  authorBotId: number | null
  authorPlace: string | null
  screenCount: number
  openComments: number
  createdAtMs: number
  updatedAtMs: number
}

export type CommentAuthor = "owner" | "agent"
export type Pin = { nodeId: string; xPct: number; yPct: number; theme: Theme }
export type CommentReply = { id: number; author: CommentAuthor; authorBotId: number | null; body: string; createdAtMs: number }

export type DesignComment = {
  id: number
  journeyId: number
  number: number
  targetNodeIds: string[]
  pin: Pin | null
  theme: Theme | null
  author: CommentAuthor
  authorBotId: number | null
  body: string
  status: "open" | "resolved"
  replies: CommentReply[]
  deliveredAtMs: number | null
  createdAtMs: number
  updatedAtMs: number
}

export type NewComment = { targetNodeIds: string[]; pin: Pin | null; theme: Theme; body: string }

export type AssetData = { asset: { id: string; mime: string; width: number; height: number; size: number }; bytes: string }

export type JourneyPatch = { authorBotId?: number; authorPlace?: string }

export type DesignEvent =
  | { journey_created: JourneySummary }
  | { journey_updated: JourneySummary }
  | { journey_deleted: number }
  | { comment_added: DesignComment }
  | { comment_updated: DesignComment }
  | { comment_resolved: DesignComment }
  | { comment_deleted: { journey: number; comment: number } }
  | "resync"
