import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import type { FrameTheme } from "./theme-tokens"

export const APP_SCHEME = "mangoapp"

const appSchema = v.object({
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  icon: v.string(),
  entry: v.string(),
  tags: v.array(v.string()),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
  createdByBot: v.nullable(v.number()),
  fileCount: v.number(),
  totalBytes: v.number(),
  background: v.boolean(),
  hasBackend: v.boolean(),
})

const backendStatusSchema = v.object({
  state: v.picklist(["building", "running", "stopped", "failed"]),
  error: v.nullable(v.string()),
  updatedAtMs: v.number(),
})

const backendLogsSchema = v.object({ build: v.string(), runtime: v.string() })

const listingSchema = v.object({ apps: v.array(appSchema), unsupported: v.boolean() })

const fileSchema = v.object({
  path: v.string(),
  bytes: v.number(),
  text: v.nullable(v.string()),
  base64: v.nullable(v.string()),
})

const detailSchema = v.object({ app: appSchema, files: v.array(fileSchema) })

const kvSchema = v.array(v.object({ key: v.string(), value: v.string() }))

const eventSchema = v.variant("type", [
  v.object({ type: v.literal("changed"), app: appSchema }),
  v.object({ type: v.literal("removed"), slug: v.string() }),
  v.object({ type: v.literal("resync") }),
  v.object({ type: v.literal("ended"), reason: v.string() }),
  v.object({ type: v.literal("backendStatus"), slug: v.string(), status: backendStatusSchema }),
  v.object({ type: v.literal("backendEvent"), slug: v.string(), event: v.string(), data: v.string() }),
])

export type App = v.InferOutput<typeof appSchema>
export type AppListing = v.InferOutput<typeof listingSchema>
export type AppFile = v.InferOutput<typeof fileSchema>
export type AppDetail = v.InferOutput<typeof detailSchema>
export type KvEntry = v.InferOutput<typeof kvSchema>[number]
export type AppsEvent = v.InferOutput<typeof eventSchema>
export type BackendStatus = v.InferOutput<typeof backendStatusSchema>
export type BackendLogs = v.InferOutput<typeof backendLogsSchema>
export type FileInput = { path: string; text?: string; base64?: string }
export type AppDraft = { slug: string; name: string; description?: string; icon?: string; files: FileInput[]; background?: boolean }
export type AppPatch = {
  name?: string
  description?: string
  icon?: string
  entry?: string
  files?: FileInput[]
  remove?: string[]
  replaceFiles?: boolean
  background?: boolean
}

export async function listApps(place: PlaceId): Promise<AppListing> {
  return v.parse(listingSchema, await invoke("apps_list", { place }))
}

export async function getApp(place: PlaceId, slug: string): Promise<AppDetail> {
  return v.parse(detailSchema, await invoke("app_get", { place, slug }))
}

export async function createApp(place: PlaceId, draft: AppDraft): Promise<App> {
  return v.parse(appSchema, await invoke("app_create", { place, draft }))
}

export async function updateApp(place: PlaceId, slug: string, patch: AppPatch): Promise<App> {
  return v.parse(appSchema, await invoke("app_update", { place, slug, patch }))
}

export async function deleteApp(place: PlaceId, slug: string): Promise<void> {
  await invoke("app_delete", { place, slug })
}

export async function listAppStorage(place: PlaceId, slug: string): Promise<KvEntry[]> {
  return v.parse(kvSchema, await invoke("app_kv_list", { place, slug }))
}

export async function getAppValue(place: PlaceId, slug: string, key: string): Promise<string | null> {
  return v.parse(v.nullable(v.string()), await invoke("app_kv_get", { place, slug, key }))
}

export async function setAppValue(place: PlaceId, slug: string, key: string, value: string): Promise<void> {
  await invoke("app_kv_set", { place, slug, key, value })
}

export async function deleteAppValue(place: PlaceId, slug: string, key: string): Promise<void> {
  await invoke("app_kv_delete", { place, slug, key })
}

export async function clearAppStorage(place: PlaceId, slug: string): Promise<void> {
  await invoke("app_kv_clear", { place, slug })
}

export async function getBackendStatus(place: PlaceId, slug: string): Promise<BackendStatus> {
  return v.parse(backendStatusSchema, await invoke("app_backend_status", { place, slug }))
}

export async function getBackendLogs(place: PlaceId, slug: string): Promise<BackendLogs> {
  return v.parse(backendLogsSchema, await invoke("app_backend_logs", { place, slug }))
}

export async function callBackend(place: PlaceId, slug: string, method: string, params: string): Promise<string> {
  return v.parse(v.string(), await invoke("app_backend_call", { place, slug, method, params }))
}

export async function restartBackend(place: PlaceId, slug: string): Promise<BackendStatus> {
  return v.parse(backendStatusSchema, await invoke("app_backend_restart", { place, slug }))
}

export async function watchApps(place: PlaceId, onEvent: (event: AppsEvent) => void): Promise<number> {
  const events = new Channel((raw) => {
    const parsed = v.safeParse(eventSchema, raw)
    onEvent(parsed.success ? parsed.output : { type: "resync" })
  })
  return v.parse(v.number(), await invoke("apps_watch", { place, events }))
}

export async function unwatchApps(watcher: number): Promise<void> {
  await invoke("apps_unwatch", { watcher })
}

export async function openAppFrame(place: PlaceId, app: App, theme: FrameTheme): Promise<string> {
  return v.parse(v.string(), await invoke("app_frame_open", { place, slug: app.slug, entry: app.entry, name: app.name, theme }))
}

export async function closeAppFrame(token: string): Promise<void> {
  await invoke("app_frame_close", { token })
}

export function appFrameUrl(place: PlaceId, app: App, token: string): string {
  const entry = app.entry.split("/").map(encodeURIComponent).join("/")
  return `${convertFileSrc("", APP_SCHEME)}${place}/${app.slug}/${entry}?mango-token=${token}`
}
