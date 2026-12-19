import { Channel, convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import type { AssetData, DesignComment, DesignEvent, Journey, JourneyPatch, JourneySummary, NewComment } from "./types"

const SCHEME = "mangodesign"

const platformSchema = v.picklist(["desktop-web", "mobile"])
const themeSchema = v.picklist(["light", "dark"])
const pointSchema = v.pipe(v.tuple([v.number(), v.number()]), v.readonly())
const rectSchema = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() })
const text = v.nullish(v.string(), null)

const variantSchema = v.nullish(v.object({ assetId: v.string(), mime: v.string(), width: v.number(), height: v.number(), sha256: v.string() }), null)

const screenSchema = v.object({
  title: v.string(),
  platform: v.nullish(platformSchema, null),
  historical: v.optional(v.boolean(), false),
  versionLabel: text,
  variants: v.object({ light: variantSchema, dark: variantSchema }),
})

const nodeSchema = v.object({
  id: v.string(),
  kind: v.picklist(["screen", "decision", "text"]),
  title: v.string(),
  subtitle: text,
  x: v.number(),
  y: v.number(),
  width: v.number(),
  height: v.number(),
  state: text,
  screen: text,
})

const edgeSchema = v.object({
  from: v.string(),
  to: v.string(),
  points: v.array(pointSchema),
  label: text,
  labelAt: v.nullish(pointSchema, null),
  tone: v.optional(v.picklist(["neutral", "error"]), "neutral"),
})

const branchSchema = v.object({
  id: v.string(),
  from: v.string(),
  title: v.string(),
  action: v.string(),
  hotspot: v.nullish(v.pipe(v.tuple([v.number(), v.number(), v.number(), v.number()]), v.readonly()), null),
  bounds: rectSchema,
  nodes: v.array(nodeSchema),
  edges: v.array(edgeSchema),
})

export const journeySchema = v.object({
  id: v.number(),
  title: v.string(),
  subtitle: text,
  platform: platformSchema,
  authorBotId: v.nullish(v.number(), null),
  authorPlace: text,
  screens: v.record(v.string(), screenSchema),
  graph: v.object({ width: v.number(), height: v.number(), nodes: v.array(nodeSchema), edges: v.array(edgeSchema) }),
  branches: v.array(branchSchema),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
})

export const summarySchema = v.object({
  id: v.number(),
  title: v.string(),
  subtitle: text,
  platform: platformSchema,
  authorBotId: v.nullish(v.number(), null),
  authorPlace: text,
  screenCount: v.number(),
  openComments: v.number(),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
})

const authorSchema = v.picklist(["owner", "agent"])

export const commentSchema = v.object({
  id: v.number(),
  journeyId: v.number(),
  number: v.number(),
  targetNodeIds: v.array(v.string()),
  pin: v.nullish(v.object({ nodeId: v.string(), xPct: v.number(), yPct: v.number(), theme: themeSchema }), null),
  theme: v.nullish(themeSchema, null),
  author: authorSchema,
  authorBotId: v.nullish(v.number(), null),
  body: v.string(),
  status: v.picklist(["open", "resolved"]),
  replies: v.array(v.object({ id: v.number(), author: authorSchema, authorBotId: v.nullish(v.number(), null), body: v.string(), createdAtMs: v.number() })),
  deliveredAtMs: v.nullish(v.number(), null),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
})

const assetDataSchema = v.object({
  asset: v.object({ id: v.string(), mime: v.string(), width: v.number(), height: v.number(), size: v.number() }),
  bytes: v.string(),
})

const eventSchema = v.union([
  v.object({ journey_created: summarySchema }),
  v.object({ journey_updated: summarySchema }),
  v.object({ journey_deleted: v.number() }),
  v.object({ comment_added: commentSchema }),
  v.object({ comment_updated: commentSchema }),
  v.object({ comment_resolved: commentSchema }),
  v.object({ comment_deleted: v.object({ journey: v.number(), comment: v.number() }) }),
  v.literal("resync"),
])

const watchSchema = v.union([v.object({ event: eventSchema }), v.object({ closed: v.string() })])

export type WatchMessage = { event: DesignEvent } | { closed: string }

async function request(place: PlaceId, body: unknown): Promise<unknown> {
  return invoke("design_request", { place, request: body })
}

function field<T extends v.GenericSchema>(key: string, schema: T, response: unknown): v.InferOutput<T> {
  const parsed: Record<string, v.InferOutput<T>> = v.parse(v.object({ [key]: schema }), response)
  return parsed[key]
}

export async function listJourneys(place: PlaceId): Promise<JourneySummary[]> {
  return field("journeys", v.array(summarySchema), await request(place, "list_journeys"))
}

export async function getJourney(place: PlaceId, journey: number): Promise<Journey> {
  return field("journey", journeySchema, await request(place, { get_journey: journey }))
}

export async function updateJourney(place: PlaceId, journey: number, patch: JourneyPatch): Promise<Journey> {
  return field("journey", journeySchema, await request(place, { update_journey: { journey, patch } }))
}

export async function deleteJourney(place: PlaceId, journey: number): Promise<void> {
  await request(place, { delete_journey: journey })
}

export async function getAsset(place: PlaceId, journey: number, asset: string): Promise<AssetData> {
  return field("asset_data", assetDataSchema, await request(place, { get_asset: { journey, asset } }))
}

export async function listComments(place: PlaceId, journey: number): Promise<DesignComment[]> {
  return field("comments", v.array(commentSchema), await request(place, { list_comments: journey }))
}

export async function addComment(place: PlaceId, journey: number, comment: NewComment): Promise<DesignComment> {
  return field("comment", commentSchema, await request(place, { add_comment: { journey, comment: { ...comment, author: "owner", authorBotId: null } } }))
}

export async function replyComment(place: PlaceId, journey: number, comment: number, body: string): Promise<DesignComment> {
  return field("comment", commentSchema, await request(place, { reply_comment: { journey, comment, author: "owner", author_bot_id: null, body } }))
}

export async function resolveComment(place: PlaceId, journey: number, comment: number, resolved: boolean): Promise<DesignComment> {
  return field("comment", commentSchema, await request(place, { resolve_comment: { journey, comment, resolved } }))
}

export async function deleteComment(place: PlaceId, journey: number, comment: number): Promise<void> {
  await request(place, { delete_comment: { journey, comment } })
}

export async function markDelivered(place: PlaceId, journey: number, comment: number): Promise<DesignComment> {
  return field("comment", commentSchema, await request(place, { mark_delivered: { journey, comment } }))
}

export async function exportFramesPng(frames: { name: string; data: string }[]): Promise<string[] | null> {
  return v.parse(v.nullable(v.array(v.string())), await invoke("design_export_frames_png", { frames }))
}

export function assetUrl(place: PlaceId, journey: number, asset: string): string {
  const base = isTauri() ? convertFileSrc("", SCHEME) : `${SCHEME}://localhost/`
  return `${base}asset/${place}/${String(journey)}/${asset}`
}

export async function watchDesign(place: PlaceId, journey: number | null, onMessage: (message: WatchMessage) => void): Promise<() => void> {
  const channel = new Channel<unknown>((raw) => {
    const parsed = v.safeParse(watchSchema, raw)
    onMessage(parsed.success ? parsed.output : { event: "resync" })
  })
  const id = v.parse(v.number(), await invoke("design_watch", { place, journey, messages: channel }))
  return () => {
    void invoke("design_unwatch", { id })
  }
}
