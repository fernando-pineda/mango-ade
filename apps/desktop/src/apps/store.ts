import { useEffect } from "react"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import {
  createApp as createAppIpc,
  deleteApp as deleteAppIpc,
  getBackendStatus,
  listApps,
  restartBackend,
  unwatchApps,
  updateApp,
  watchApps,
  type App,
  type AppDraft,
  type AppPatch,
  type AppsEvent,
  type BackendStatus,
} from "./ipc"

export type PlaceApps = { apps: readonly App[]; loaded: boolean; error: string | null; unsupported: boolean }

export type AppRef = { place: PlaceId; slug: string }

export type AppDialog =
  | { kind: "new"; place: PlaceId | null }
  | { kind: "rename"; place: PlaceId; app: App }
  | { kind: "delete"; place: PlaceId; app: App }

export type AppPanel = "code" | "storage" | "backend" | null

export type BackendEventListener = (place: PlaceId, slug: string, event: string, data: string) => void

const EMPTY: PlaceApps = { apps: [], loaded: false, error: null, unsupported: false }
const RETRY_MS = [2000, 5000, 10_000, 30_000] as const

export const appsStore = createStore<ReadonlyMap<PlaceId, PlaceApps>>(new Map())
export const selectedAppStore = createStore<AppRef | null>(null)
export const appsQueryStore = createStore("")
export const appDialogStore = createStore<AppDialog | null>(null)
export const appPanelStore = createStore<AppPanel>(null)
export const backendStatusStore = createStore<ReadonlyMap<string, BackendStatus>>(new Map())

export type AppsSection = "apps" | "widgets"

export const appsSectionStore = createStore<AppsSection>("apps")

const backendListeners = new Set<BackendEventListener>()

export function backendKey(place: PlaceId, slug: string): string {
  return `${place}/${slug}`
}

function setBackendStatus(place: PlaceId, slug: string, status: BackendStatus | null) {
  const next = new Map(backendStatusStore.get())
  const key = backendKey(place, slug)
  const current = next.get(key)
  if (status === null) next.delete(key)
  else if (current !== undefined && current.updatedAtMs > status.updatedAtMs) return
  else next.set(key, status)
  backendStatusStore.set(next)
}

export function onBackendEvent(listener: BackendEventListener): () => void {
  backendListeners.add(listener)
  return () => {
    backendListeners.delete(listener)
  }
}

export async function loadBackendStatus(place: PlaceId, slug: string): Promise<BackendStatus> {
  const status = await getBackendStatus(place, slug)
  setBackendStatus(place, slug, status)
  return status
}

function reloadBackendStatuses(place: PlaceId) {
  for (const app of placeApps(place).apps) {
    if (!app.hasBackend) continue
    loadBackendStatus(place, app.slug).catch(() => {
      setBackendStatus(place, app.slug, null)
    })
  }
}

export async function restartAppBackend(place: PlaceId, slug: string): Promise<BackendStatus> {
  const status = await restartBackend(place, slug)
  setBackendStatus(place, slug, status)
  return status
}

const generations = new Map<PlaceId, number>()
const inFlight = new Map<PlaceId, { changed: Map<string, App>; removed: Set<string> }>()
const live = new Map<PlaceId, { users: number; watcher: number | null; retry: ReturnType<typeof setTimeout> | null; attempt: number }>()

export function placeApps(place: PlaceId): PlaceApps {
  return appsStore.get().get(place) ?? EMPTY
}

function update(place: PlaceId, change: (previous: PlaceApps) => PlaceApps) {
  appsStore.set(new Map(appsStore.get()).set(place, change(placeApps(place))))
}

export function sortApps(apps: readonly App[]): App[] {
  return [...apps].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug))
}

export function filterApps(apps: readonly App[], query: string): App[] {
  const needle = query.trim().toLowerCase()
  if (needle === "") return [...apps]
  return apps.filter((app) =>
    [app.name, app.slug, app.description, ...app.tags].some((field) => field.toLowerCase().includes(needle)),
  )
}

export function upsertApp(place: PlaceId, app: App) {
  update(place, (previous) => {
    const existing = previous.apps.find((current) => current.slug === app.slug)
    if (existing !== undefined && existing.updatedAtMs > app.updatedAtMs) return previous
    return {
      ...previous,
      apps: sortApps([...previous.apps.filter((current) => current.slug !== app.slug), app]),
    }
  })
}

function forget(place: PlaceId, slug: string) {
  update(place, (previous) => ({ ...previous, apps: previous.apps.filter((app) => app.slug !== slug) }))
  const selected = selectedAppStore.get()
  if (selected?.place === place && selected.slug === slug) selectedAppStore.set(null)
}

export function mergeListing(listed: readonly App[], changed: ReadonlyMap<string, App>, removed: ReadonlySet<string>): App[] {
  const bySlug = new Map(listed.filter((app) => !removed.has(app.slug)).map((app) => [app.slug, app]))
  for (const [slug, app] of changed) {
    const current = bySlug.get(slug)
    if (current === undefined || current.updatedAtMs <= app.updatedAtMs) bySlug.set(slug, app)
  }
  return sortApps([...bySlug.values()])
}

export async function refreshApps(place: PlaceId): Promise<PlaceApps> {
  const generation = (generations.get(place) ?? 0) + 1
  generations.set(place, generation)
  const seen = { changed: new Map<string, App>(), removed: new Set<string>() }
  inFlight.set(place, seen)
  try {
    const listing = await listApps(place)
    if (generations.get(place) === generation) {
      const apps = mergeListing(listing.apps, seen.changed, seen.removed)
      update(place, () => ({ apps, loaded: true, error: null, unsupported: listing.unsupported }))
    }
  } catch (failure) {
    if (generations.get(place) === generation) {
      update(place, (previous) => ({ ...previous, loaded: true, error: String(failure) }))
    }
  } finally {
    if (inFlight.get(place) === seen) inFlight.delete(place)
  }
  return placeApps(place)
}

export function applyAppsEvent(place: PlaceId, event: AppsEvent) {
  switch (event.type) {
    case "changed": {
      const seen = inFlight.get(place)
      seen?.removed.delete(event.app.slug)
      seen?.changed.set(event.app.slug, event.app)
      upsertApp(place, event.app)
      if (!event.app.hasBackend) setBackendStatus(place, event.app.slug, null)
      return
    }
    case "removed": {
      const seen = inFlight.get(place)
      seen?.changed.delete(event.slug)
      seen?.removed.add(event.slug)
      forget(place, event.slug)
      setBackendStatus(place, event.slug, null)
      return
    }
    case "backendStatus":
      setBackendStatus(place, event.slug, event.status)
      return
    case "backendEvent":
      for (const listener of backendListeners) listener(place, event.slug, event.event, event.data)
      return
    case "resync":
      void refreshApps(place).then(() => {
        reloadBackendStatuses(place)
      })
      return
    case "ended": {
      const entry = live.get(place)
      if (entry === undefined) return
      entry.watcher = null
      schedule(place)
      return
    }
  }
}

function schedule(place: PlaceId) {
  const entry = live.get(place)
  if (entry === undefined || entry.retry !== null) return
  const delay = RETRY_MS[Math.min(entry.attempt, RETRY_MS.length - 1)]
  entry.attempt += 1
  entry.retry = setTimeout(() => {
    entry.retry = null
    void connect(place)
  }, delay)
}

async function connect(place: PlaceId) {
  const watcher = await watchApps(place, (event) => {
    applyAppsEvent(place, event)
  }).catch(() => null)
  const entry = live.get(place)
  if (entry === undefined || entry.users === 0 || entry.watcher !== null) {
    if (watcher !== null) void unwatchApps(watcher)
    return
  }
  entry.watcher = watcher
  const listed = await refreshApps(place)
  if (watcher !== null) reloadBackendStatuses(place)
  if (watcher !== null) entry.attempt = 0
  else if (!listed.unsupported) schedule(place)
}

export function retainApps(place: PlaceId): () => void {
  const entry = live.get(place) ?? { users: 0, watcher: null, retry: null, attempt: 0 }
  live.set(place, entry)
  entry.users += 1
  if (entry.users === 1) void connect(place)
  return () => {
    entry.users -= 1
    if (entry.users > 0) return
    if (entry.retry !== null) clearTimeout(entry.retry)
    if (entry.watcher !== null) void unwatchApps(entry.watcher)
    live.delete(place)
  }
}

export function useAppsLive(places: readonly PlaceId[]) {
  const key = places.join(",")
  useEffect(() => {
    const releases = (key === "" ? [] : key.split(",")).map(retainApps)
    return () => {
      for (const release of releases) release()
    }
  }, [key])
}

export async function createApp(place: PlaceId, draft: AppDraft): Promise<App> {
  const created = await createAppIpc(place, draft)
  upsertApp(place, created)
  selectedAppStore.set({ place, slug: created.slug })
  return created
}

export async function patchApp(place: PlaceId, slug: string, patch: AppPatch): Promise<App> {
  const updated = await updateApp(place, slug, patch)
  upsertApp(place, updated)
  return updated
}

export async function removeApp(place: PlaceId, slug: string): Promise<void> {
  await deleteAppIpc(place, slug)
  forget(place, slug)
}

export function selectApp(place: PlaceId, slug: string) {
  selectedAppStore.set({ place, slug })
}

export function findApp(byPlace: ReadonlyMap<PlaceId, PlaceApps>, ref: AppRef | null): App | null {
  if (ref === null) return null
  return byPlace.get(ref.place)?.apps.find((app) => app.slug === ref.slug) ?? null
}

export function liveWatchers(): ReadonlyMap<PlaceId, { users: number; watcher: number | null }> {
  return live
}
