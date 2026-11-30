import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"
import { loadStored } from "@/lib/stored"

const STORAGE_KEY = "mango.recent-dirs.v1"
const MAX_RECENT = 8

const recentSchema = v.record(v.string(), v.array(v.string()))

function load(): Record<string, string[]> {
  return loadStored(STORAGE_KEY, recentSchema, {})
}

export function recentDirs(place: PlaceId): string[] {
  return load()[place] ?? []
}

export function rememberDir(place: PlaceId, dir: string) {
  const all = load()
  const kept = (all[place] ?? []).filter((known) => known !== dir)
  all[place] = [dir, ...kept].slice(0, MAX_RECENT)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
}
