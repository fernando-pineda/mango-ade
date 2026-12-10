import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export const BOT_DRAFTS_STORAGE_KEY = "mango.bot-drafts.v1"

const draftsSchema = v.record(v.string(), v.object({ text: v.string() }))

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function loadDrafts(): ReadonlyMap<string, string> {
  try {
    const raw = storage()?.getItem(BOT_DRAFTS_STORAGE_KEY) ?? null
    if (raw === null) return new Map()
    const checked = v.safeParse(draftsSchema, JSON.parse(raw))
    if (!checked.success) return new Map()
    return new Map(Object.entries(checked.output).flatMap(([key, draft]) => (draft.text === "" ? [] : [[key, draft.text] as const])))
  } catch {
    return new Map()
  }
}

function saveDrafts(drafts: ReadonlyMap<string, string>): void {
  const store = storage()
  if (store === null) return
  try {
    if (drafts.size === 0) store.removeItem(BOT_DRAFTS_STORAGE_KEY)
    else store.setItem(BOT_DRAFTS_STORAGE_KEY, JSON.stringify(Object.fromEntries([...drafts].map(([key, text]) => [key, { text }]))))
  } catch {
    return
  }
}

const draftsStore = createStore<ReadonlyMap<string, string>>(loadDrafts(), saveDrafts)

function draftKey(place: PlaceId, bot: number): string {
  return `${place}:${String(bot)}`
}

export function getBotDraft(place: PlaceId, bot: number): string {
  return draftsStore.get().get(draftKey(place, bot)) ?? ""
}

export function setBotDraft(place: PlaceId, bot: number, text: string): void {
  const key = draftKey(place, bot)
  const current = draftsStore.get()
  if ((current.get(key) ?? "") === text) return
  const next = new Map(current)
  if (text === "") next.delete(key)
  else next.set(key, text)
  draftsStore.set(next)
}

export function useBotDraft(place: PlaceId, bot: number): string {
  const key = draftKey(place, bot)
  return draftsStore.use((current) => current.get(key) ?? "")
}
