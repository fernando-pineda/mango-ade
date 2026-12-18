import { isTauri, type PluginListener } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

import { isLocalPlace, type PlaceId } from "@/lib/ipc"
import { IS_ANDROID } from "@/lib/platform"
import { isConnected } from "@/lib/place-status"
import { report } from "@/lib/report"
import { subscribeMobileForeground } from "@/mobile/mobile-lifecycle"
import { placesStore } from "@/state/places"

import { ackPendingActions, applyWidgetAction, onHomeScreenReload, pendingActions, syncHomeScreen, takeLink, type PendingAction } from "./ipc"
import { followLink, linkToken } from "./link"
import { isObject } from "./schema"
import { findWidget, refreshWidgets, retainWidgets, upsertWidget, widgetsStore, type PlaceWidgets } from "./store"
import { statePath } from "./template"

const LINK_EVENT = "mango-link"
const SYNC_DELAY_MS = 400
const STALE_ACTION_MS = 24 * 60 * 60 * 1000

export function authoritativePlaces(byPlace: ReadonlyMap<PlaceId, PlaceWidgets>): PlaceId[] {
  return [...byPlace.entries()]
    .filter(([, listed]) => listed.loaded && listed.error === null && !listed.unsupported)
    .map(([place]) => place)
    .sort((a, b) => a.localeCompare(b))
}

export function homeScreenSnapshot(byPlace: ReadonlyMap<PlaceId, PlaceWidgets>, places: readonly PlaceId[], nowMs: number, token: string): string {
  const widgets = places.flatMap((place) =>
    (byPlace.get(place)?.widgets ?? []).map((widget) => ({ place, slug: widget.slug, createdByBot: widget.createdByBot, spec: widget.spec })),
  )
  return JSON.stringify({ version: 1, updatedAtMs: nowMs, linkToken: token, widgets })
}

function connectedRemotes(): PlaceId[] {
  return placesStore
    .get()
    .places.filter((snapshot) => isConnected(snapshot) && !isLocalPlace(snapshot.place))
    .map((snapshot) => snapshot.place)
}

function resetSince(entry: PendingAction): boolean {
  const reset = findWidget(widgetsStore.get(), entry)?.spec.reset
  if (!isObject(reset) || !isObject(reset.state) || typeof reset.last_at !== "number" || entry.atMs >= reset.last_at) return false
  const [key] = typeof entry.action.path === "string" ? statePath(entry.action.path) : []
  return key !== undefined && Object.hasOwn(reset.state, key)
}

export async function replayPendingActions(
  pending: readonly PendingAction[],
  nowMs: number,
  reachable: (place: PlaceId) => boolean,
  ack: (id: string) => Promise<void>,
): Promise<void> {
  await Promise.all([...new Set(pending.map((entry) => entry.place))].map(refreshWidgets))
  for (const entry of pending) {
    if (resetSince(entry)) {
      await ack(entry.id)
      continue
    }
    try {
      upsertWidget(entry.place, await applyWidgetAction(entry.place, entry.slug, entry.action))
    } catch (failure) {
      report(failure)
      if (!reachable(entry.place) && nowMs - entry.atMs <= STALE_ACTION_MS) continue
    }
    await ack(entry.id)
  }
}

async function followPendingLink() {
  const link = await takeLink()
  if (link !== null) await followLink(link)
}

export function startHomeScreenWidgets(android = IS_ANDROID): () => void {
  if (android || !isTauri()) return () => undefined
  const stops: (() => void)[] = []
  const releases = new Map<PlaceId, () => void>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()
  let queued: Promise<void> | null = null
  let available = true

  const drainOnce = async () => {
    const connected = new Set(connectedRemotes())
    if (connected.size === 0) return
    const ready = (await pendingActions()).filter((entry) => connected.has(entry.place))
    await replayPendingActions(ready, Date.now(), (place) => connectedRemotes().includes(place), (id) => ackPendingActions([id]))
  }

  const drain = (): Promise<void> => {
    if (queued === null) {
      queued = chain
        .then(() => {
          queued = null
          return drainOnce()
        })
        .catch(report)
      chain = queued
    }
    return queued
  }

  const push = async (retry = true) => {
    if (!available) return
    const byPlace = widgetsStore.get()
    const places = authoritativePlaces(byPlace)
    const known = placesStore.get().places.map((snapshot) => snapshot.place)
    const status = await syncHomeScreen(homeScreenSnapshot(byPlace, places, Date.now(), linkToken()), places, known)
    if (status === "unavailable") available = false
    if (status === "deferred" && retry) {
      await drain()
      await push(false)
    }
  }

  const sync = () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void push().catch(report)
    }, SYNC_DELAY_MS)
  }

  const follow = () => {
    const wanted = new Set(connectedRemotes())
    for (const [place, release] of releases) {
      if (!wanted.has(place)) {
        release()
        releases.delete(place)
      }
    }
    for (const place of wanted) if (!releases.has(place)) releases.set(place, retainWidgets(place))
    void drain()
  }

  const unlisten = listen(LINK_EVENT, () => {
    void followPendingLink().catch(report)
  })
  stops.push(() => {
    void unlisten.then((stop) => {
      stop()
    })
  })
  void followPendingLink().catch(report)

  follow()
  stops.push(placesStore.subscribe(follow))
  stops.push(widgetsStore.subscribe(sync))
  stops.push(
    subscribeMobileForeground((active) => {
      if (active) void drain()
    }),
  )
  const reload: Promise<PluginListener> = onHomeScreenReload(() => {
    void (async () => {
      await drain()
      await Promise.all([...releases.keys()].map(refreshWidgets))
      await push()
    })().catch(report)
  })
  stops.push(() => {
    void reload.then((listener) => listener.unregister())
  })
  return () => {
    if (timer !== null) clearTimeout(timer)
    for (const stop of stops) stop()
    for (const release of releases.values()) release()
  }
}
