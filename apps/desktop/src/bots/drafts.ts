import * as v from "valibot"

import {
  createAttachment,
  revokeAttachmentUrl,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { indexedDbDraftFiles, type DraftFilesPersistence, type StoredDraftFile } from "./draft-files-db"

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

type DraftFiles = ReadonlyMap<string, readonly PromptInputAttachmentFile[]>

const NO_FILES: readonly PromptInputAttachmentFile[] = []

function toStored({ id, file, path }: PromptInputAttachmentFile): StoredDraftFile {
  return path === undefined ? { id, file } : { id, file, path }
}

function fromStored({ id, file, path }: StoredDraftFile): PromptInputAttachmentFile {
  const attachment = createAttachment(file, id)
  return path === undefined ? attachment : { ...attachment, path }
}

export function createDraftFilesStore(persistence: DraftFilesPersistence | null) {
  const store = createStore<DraftFiles>(new Map())
  const touched = new Set<string>()
  let hydrating = persistence !== null
  let queue: Promise<void> = Promise.resolve()

  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch(() => undefined)
  }

  const write = (key: string, files: readonly PromptInputAttachmentFile[]) => {
    if (files.length === 0 && (store.get().get(key) ?? NO_FILES).length === 0) return
    const next = new Map(store.get())
    if (files.length === 0) next.delete(key)
    else next.set(key, files)
    if (hydrating) touched.add(key)
    store.set(next)
    if (persistence === null) return
    const stored = files.map(toStored)
    enqueue(() => persistence.save(key, stored))
  }

  if (persistence !== null) {
    enqueue(async () => {
      try {
        const stored = await persistence.load()
        const next = new Map(store.get())
        for (const [key, files] of stored) {
          if (touched.has(key) || next.has(key) || files.length === 0) continue
          next.set(key, files.map(fromStored))
        }
        store.set(next)
      } finally {
        hydrating = false
        touched.clear()
      }
    })
  }

  return {
    get: (key: string) => store.get().get(key) ?? NO_FILES,
    use: (key: string) => store.use((current) => current.get(key) ?? NO_FILES),
    set: write,
    restore: (key: string, files: readonly PromptInputAttachmentFile[]) => {
      const current = store.get().get(key) ?? NO_FILES
      const taken = new Set(current.map((item) => item.id))
      write(key, [...files.filter((item) => !taken.has(item.id)), ...current])
    },
    discard: (key: string) => {
      for (const item of store.get().get(key) ?? NO_FILES) revokeAttachmentUrl(item)
      write(key, NO_FILES)
    },
    keys: () => [...store.get().keys()],
  }
}

const draftFiles = createDraftFilesStore(indexedDbDraftFiles())

export function useBotDraftFiles(place: PlaceId, bot: number): readonly PromptInputAttachmentFile[] {
  return draftFiles.use(draftKey(place, bot))
}

export function getBotDraftFiles(place: PlaceId, bot: number): readonly PromptInputAttachmentFile[] {
  return draftFiles.get(draftKey(place, bot))
}

export function setBotDraftFiles(place: PlaceId, bot: number, files: readonly PromptInputAttachmentFile[]): void {
  draftFiles.set(draftKey(place, bot), files)
}

export function restoreBotDraftFiles(place: PlaceId, bot: number, files: readonly PromptInputAttachmentFile[]): void {
  draftFiles.restore(draftKey(place, bot), files)
}

export function discardBotDraftFiles(place: PlaceId, bot: number): void {
  draftFiles.discard(draftKey(place, bot))
}

export function pruneBotDraftFiles(place: PlaceId, liveBots: ReadonlySet<number>): void {
  const prefix = `${place}:`
  for (const key of draftFiles.keys()) {
    if (key.startsWith(prefix) && !liveBots.has(Number(key.slice(prefix.length)))) draftFiles.discard(key)
  }
}
