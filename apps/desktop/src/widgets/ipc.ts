import { addPluginListener, Channel, invoke, type PluginListener } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import type { Json, JsonObject } from "./schema"

const PLUGIN = "mango-widgets"

const jsonSchema = v.custom<Json>(() => true)
const specSchema = v.record(v.string(), jsonSchema)

const widgetSchema = v.object({
  slug: v.string(),
  spec: specSchema,
  createdByBot: v.nullable(v.number()),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
  revision: v.number(),
  lastRefreshMs: v.nullable(v.number()),
  lastError: v.nullable(v.string()),
})

const listingSchema = v.object({ widgets: v.array(widgetSchema), unsupported: v.boolean() })

const eventSchema = v.variant("type", [
  v.object({ type: v.literal("created"), widget: widgetSchema }),
  v.object({ type: v.literal("updated"), widget: widgetSchema }),
  v.object({ type: v.literal("dataChanged"), widget: widgetSchema }),
  v.object({ type: v.literal("deleted"), slug: v.string() }),
  v.object({ type: v.literal("resync") }),
  v.object({ type: v.literal("ended"), reason: v.string() }),
])

const pendingSchema = v.array(v.object({ id: v.string(), place: v.string(), slug: v.string(), action: specSchema, atMs: v.number() }))

const syncSchema = v.object({ status: v.picklist(["written", "deferred", "unavailable"]) })

export type Widget = v.InferOutput<typeof widgetSchema>
export type WidgetListing = v.InferOutput<typeof listingSchema>
export type WidgetsEvent = v.InferOutput<typeof eventSchema>
export type PendingAction = v.InferOutput<typeof pendingSchema>[number]
export type SyncStatus = v.InferOutput<typeof syncSchema>["status"]

export async function listWidgets(place: PlaceId): Promise<WidgetListing> {
  return v.parse(listingSchema, await invoke("widgets_list", { place }))
}

export async function createWidget(place: PlaceId, slug: string, spec: JsonObject): Promise<Widget> {
  return v.parse(widgetSchema, await invoke("widget_create", { place, slug, spec }))
}

export async function updateWidget(place: PlaceId, slug: string, patch: JsonObject): Promise<Widget> {
  return v.parse(widgetSchema, await invoke("widget_update", { place, slug, patch }))
}

export async function applyWidgetAction(place: PlaceId, slug: string, action: JsonObject): Promise<Widget> {
  return v.parse(widgetSchema, await invoke("widget_apply_action", { place, slug, action }))
}

export async function refreshWidget(place: PlaceId, slug: string): Promise<Widget> {
  return v.parse(widgetSchema, await invoke("widget_refresh", { place, slug }))
}

export async function deleteWidget(place: PlaceId, slug: string): Promise<void> {
  await invoke("widget_delete", { place, slug })
}

export async function watchWidgets(place: PlaceId, onEvent: (event: WidgetsEvent) => void): Promise<number> {
  const events = new Channel((raw) => {
    const parsed = v.safeParse(eventSchema, raw)
    onEvent(parsed.success ? parsed.output : { type: "resync" })
  })
  return v.parse(v.number(), await invoke("widgets_watch", { place, events }))
}

export async function unwatchWidgets(watcher: number): Promise<void> {
  await invoke("widgets_unwatch", { watcher })
}

export async function takeLink(): Promise<string | null> {
  return v.parse(v.nullable(v.string()), await invoke("widget_take_link"))
}

export async function syncHomeScreen(snapshot: string, places: readonly PlaceId[], known: readonly PlaceId[]): Promise<SyncStatus> {
  return v.parse(syncSchema, await invoke(`plugin:${PLUGIN}|sync_widgets`, { snapshot, places, known })).status
}

export async function pendingActions(): Promise<PendingAction[]> {
  const raw = v.parse(v.object({ actions: v.string() }), await invoke(`plugin:${PLUGIN}|pending_actions`))
  const parsed = v.safeParse(pendingSchema, JSON.parse(raw.actions))
  return parsed.success ? parsed.output : []
}

export async function ackPendingActions(ids: readonly string[]): Promise<void> {
  await invoke(`plugin:${PLUGIN}|ack_pending_actions`, { ids })
}

export function onHomeScreenReload(listener: () => void): Promise<PluginListener> {
  return addPluginListener(PLUGIN, "widgetReload", listener)
}
