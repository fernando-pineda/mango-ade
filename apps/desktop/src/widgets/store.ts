import { useEffect } from "react"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { listWidgets, unwatchWidgets, watchWidgets, type Widget, type WidgetsEvent } from "./ipc"
import type { WidgetSize } from "./schema"

export type PlaceWidgets = { widgets: readonly Widget[]; loaded: boolean; error: string | null; unsupported: boolean }

export type WidgetRef = { place: PlaceId; slug: string }

const EMPTY: PlaceWidgets = { widgets: [], loaded: false, error: null, unsupported: false }
const RETRY_MS = [2000, 5000, 10_000, 30_000] as const

export const widgetsStore = createStore<ReadonlyMap<PlaceId, PlaceWidgets>>(new Map())
export const selectedWidgetStore = createStore<WidgetRef | null>(null)
export const previewSizeStore = createStore<ReadonlyMap<string, WidgetSize>>(new Map())

const generations = new Map<PlaceId, number>()
const live = new Map<PlaceId, { users: number; watcher: number | null; retry: ReturnType<typeof setTimeout> | null; attempt: number }>()

export function widgetKey(place: PlaceId, slug: string): string {
  return `${place}/${slug}`
}

export function placeWidgets(place: PlaceId): PlaceWidgets {
  return widgetsStore.get().get(place) ?? EMPTY
}

function update(place: PlaceId, change: (previous: PlaceWidgets) => PlaceWidgets) {
  widgetsStore.set(new Map(widgetsStore.get()).set(place, change(placeWidgets(place))))
}

function title(widget: Widget): string {
  return typeof widget.spec.title === "string" ? widget.spec.title : widget.slug
}

export function sortWidgets(widgets: readonly Widget[]): Widget[] {
  return [...widgets].sort((a, b) => title(a).localeCompare(title(b)) || a.slug.localeCompare(b.slug))
}

function isNewer(known: Widget, other: Widget): boolean {
  return known.createdAtMs === other.createdAtMs && known.revision > other.revision
}

export function upsertWidget(place: PlaceId, widget: Widget, force = false) {
  update(place, (previous) => {
    const existing = previous.widgets.find((current) => current.slug === widget.slug)
    if (!force && existing !== undefined && isNewer(existing, widget)) return previous
    return { ...previous, widgets: sortWidgets([...previous.widgets.filter((current) => current.slug !== widget.slug), widget]) }
  })
}

export function forgetWidget(place: PlaceId, slug: string) {
  update(place, (previous) => ({ ...previous, widgets: previous.widgets.filter((widget) => widget.slug !== slug) }))
  const selected = selectedWidgetStore.get()
  if (selected?.place === place && selected.slug === slug) selectedWidgetStore.set(null)
}

export async function refreshWidgets(place: PlaceId): Promise<PlaceWidgets> {
  const generation = (generations.get(place) ?? 0) + 1
  generations.set(place, generation)
  try {
    const listing = await listWidgets(place)
    if (generations.get(place) === generation) {
      update(place, (previous) => ({
        widgets: sortWidgets(
          listing.widgets.map((listed) => {
            const known = previous.widgets.find((current) => current.slug === listed.slug)
            return known !== undefined && isNewer(known, listed) ? known : listed
          }),
        ),
        loaded: true,
        error: null,
        unsupported: listing.unsupported,
      }))
    }
  } catch (failure) {
    if (generations.get(place) === generation) update(place, (previous) => ({ ...previous, loaded: true, error: String(failure) }))
  }
  return placeWidgets(place)
}

export function applyWidgetsEvent(place: PlaceId, event: WidgetsEvent) {
  switch (event.type) {
    case "created":
    case "updated":
    case "dataChanged":
      upsertWidget(place, event.widget)
      return
    case "deleted":
      forgetWidget(place, event.slug)
      return
    case "resync":
      void refreshWidgets(place)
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
  const watcher = await watchWidgets(place, (event) => {
    applyWidgetsEvent(place, event)
  }).catch(() => null)
  const entry = live.get(place)
  if (entry === undefined || entry.users === 0 || entry.watcher !== null) {
    if (watcher !== null) void unwatchWidgets(watcher)
    return
  }
  entry.watcher = watcher
  const listed = await refreshWidgets(place)
  if (watcher !== null) entry.attempt = 0
  else if (!listed.unsupported) schedule(place)
}

export function retainWidgets(place: PlaceId): () => void {
  const entry = live.get(place) ?? { users: 0, watcher: null, retry: null, attempt: 0 }
  live.set(place, entry)
  entry.users += 1
  if (entry.users === 1) void connect(place)
  return () => {
    entry.users -= 1
    if (entry.users > 0) return
    if (entry.retry !== null) clearTimeout(entry.retry)
    if (entry.watcher !== null) void unwatchWidgets(entry.watcher)
    live.delete(place)
  }
}

export function useWidgetsLive(places: readonly PlaceId[]) {
  const key = places.join(",")
  useEffect(() => {
    const releases = (key === "" ? [] : key.split(",")).map(retainWidgets)
    return () => {
      for (const release of releases) release()
    }
  }, [key])
}

export function findWidget(byPlace: ReadonlyMap<PlaceId, PlaceWidgets>, ref: WidgetRef | null): Widget | null {
  if (ref === null) return null
  return byPlace.get(ref.place)?.widgets.find((widget) => widget.slug === ref.slug) ?? null
}

export function liveWidgetWatchers(): ReadonlyMap<PlaceId, { users: number; watcher: number | null }> {
  return live
}
