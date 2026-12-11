import { useEffect, useState } from "react"

import type { PlaceId } from "@/lib/ipc"

import { getAsset } from "./ipc"

type Entry = { refs: number; url: Promise<string>; idle: number }

const entries = new Map<string, Entry>()
const KEEP_IDLE = 48

function decode(mime: string, base64: string): string {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
  return URL.createObjectURL(new Blob([bytes], { type: mime }))
}

function evict() {
  const idle = [...entries.entries()].filter(([, entry]) => entry.refs === 0).sort((a, b) => a[1].idle - b[1].idle)
  for (const [key, entry] of idle.slice(0, Math.max(0, idle.length - KEEP_IDLE))) {
    entries.delete(key)
    void entry.url.then((url) => {
      URL.revokeObjectURL(url)
    })
  }
}

function acquire(place: PlaceId, project: number, asset: number): Promise<string> {
  const key = `${place}:${String(project)}:${String(asset)}`
  const existing = entries.get(key)
  if (existing !== undefined) {
    existing.refs += 1
    return existing.url
  }
  const url = getAsset(place, project, asset).then((data) => decode(data.asset.mime, data.bytes))
  entries.set(key, { refs: 1, url, idle: 0 })
  url.catch(() => {
    entries.delete(key)
  })
  return url
}

function releaseUrl(place: PlaceId, project: number, asset: number) {
  const entry = entries.get(`${place}:${String(project)}:${String(asset)}`)
  if (entry === undefined) return
  entry.refs -= 1
  if (entry.refs <= 0) {
    entry.refs = 0
    entry.idle = performance.now()
    evict()
  }
}

export function useAssetUrl(place: PlaceId | null, project: number | null, asset: number | null): string | null {
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null)
  const key = place === null || project === null || asset === null ? null : `${place}:${String(project)}:${String(asset)}`
  useEffect(() => {
    if (place === null || project === null || asset === null || key === null) return
    let alive = true
    acquire(place, project, asset)
      .then((url) => {
        if (alive) setLoaded({ key, url })
      })
      .catch(() => {})
    return () => {
      alive = false
      releaseUrl(place, project, asset)
    }
  }, [place, project, asset, key])
  return loaded !== null && loaded.key === key ? loaded.url : null
}
