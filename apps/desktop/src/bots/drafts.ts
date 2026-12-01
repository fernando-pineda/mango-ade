import { useCallback, useEffect, useRef, type ChangeEvent, type SyntheticEvent } from "react"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export const BOT_DRAFTS_STORAGE_KEY = "mango.bot-drafts.v1"

export type BotDraft = {
  text: string
  selectionStart?: number
  selectionEnd?: number
}

const EMPTY_DRAFT: BotDraft = { text: "" }

const draftSchema = v.object({
  text: v.string(),
  selectionStart: v.optional(v.number()),
  selectionEnd: v.optional(v.number()),
})

function botDraftKey(place: PlaceId, botId: number): string {
  return `${place}:${String(botId)}`
}

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function clampOffset(offset: number | undefined, max: number): number | undefined {
  if (offset === undefined || !Number.isFinite(offset)) return undefined
  return Math.max(0, Math.min(Math.trunc(offset), max))
}

function normalizeDraft(draft: BotDraft): BotDraft | null {
  if (draft.text.length === 0) return null
  const start = clampOffset(draft.selectionStart, draft.text.length)
  const end = clampOffset(draft.selectionEnd, draft.text.length)
  if (start === undefined && end === undefined) return { text: draft.text }
  const resolvedStart = start ?? end ?? draft.text.length
  const resolvedEnd = end ?? resolvedStart
  return {
    text: draft.text,
    selectionStart: Math.min(resolvedStart, resolvedEnd),
    selectionEnd: Math.max(resolvedStart, resolvedEnd),
  }
}

function loadDrafts(): ReadonlyMap<string, BotDraft> {
  const store = storage()
  if (store === null) return new Map()
  let raw: string | null
  try {
    raw = store.getItem(BOT_DRAFTS_STORAGE_KEY)
  } catch {
    return new Map()
  }
  if (raw === null) return new Map()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return new Map()
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return new Map()
  const loaded = new Map<string, BotDraft>()
  for (const [key, entry] of Object.entries(parsed)) {
    const checked = v.safeParse(draftSchema, entry)
    if (!checked.success) continue
    const normalized = normalizeDraft(checked.output)
    if (normalized !== null) loaded.set(key, normalized)
  }
  return loaded
}

function saveDrafts(drafts: ReadonlyMap<string, BotDraft>): void {
  const store = storage()
  if (store === null) return
  try {
    if (drafts.size === 0) store.removeItem(BOT_DRAFTS_STORAGE_KEY)
    else store.setItem(BOT_DRAFTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(drafts)))
  } catch {
    return
  }
}

function draftsEqual(a: BotDraft | undefined, b: BotDraft | null): boolean {
  if (a === undefined || b === null) return a === undefined && b === null
  return a.text === b.text && a.selectionStart === b.selectionStart && a.selectionEnd === b.selectionEnd
}

const botDraftsStore = createStore<ReadonlyMap<string, BotDraft>>(loadDrafts(), saveDrafts)

export function getBotDraft(place: PlaceId, botId: number): BotDraft {
  return botDraftsStore.get().get(botDraftKey(place, botId)) ?? EMPTY_DRAFT
}

export function setBotDraft(place: PlaceId, botId: number, draft: BotDraft): void {
  const key = botDraftKey(place, botId)
  const current = botDraftsStore.get()
  const normalized = normalizeDraft(draft)
  if (draftsEqual(current.get(key), normalized)) return
  const next = new Map(current)
  if (normalized === null) next.delete(key)
  else next.set(key, normalized)
  botDraftsStore.set(next)
}

export function updateBotDraftSelection(
  place: PlaceId,
  botId: number,
  selectionStart: number,
  selectionEnd: number,
): void {
  const key = botDraftKey(place, botId)
  const current = botDraftsStore.get().get(key)
  if (current === undefined) return
  setBotDraft(place, botId, {
    text: current.text,
    selectionStart,
    selectionEnd,
  })
}

export function clearBotDraft(place: PlaceId, botId: number): void {
  const key = botDraftKey(place, botId)
  const current = botDraftsStore.get()
  if (!current.has(key)) return
  const next = new Map(current)
  next.delete(key)
  botDraftsStore.set(next)
}

export function restoreDraftSelection(
  element: Pick<HTMLTextAreaElement, "setSelectionRange">,
  draft: BotDraft,
): void {
  const normalized = normalizeDraft(draft)
  if (normalized?.selectionStart === undefined || normalized.selectionEnd === undefined) return
  element.setSelectionRange(normalized.selectionStart, normalized.selectionEnd)
}

export function useBotDraft(place: PlaceId, botId: number) {
  const key = botDraftKey(place, botId)
  const draft = botDraftsStore.use((current) => current.get(key) ?? EMPTY_DRAFT)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const element = textareaRef.current
    if (element === null) return
    restoreDraftSelection(element, getBotDraft(place, botId))
  }, [place, botId])

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget
      setBotDraft(place, botId, {
        text: target.value,
        selectionStart: target.selectionStart,
        selectionEnd: target.selectionEnd,
      })
    },
    [place, botId],
  )

  const syncSelection = useCallback(
    (event: SyntheticEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget
      updateBotDraftSelection(place, botId, target.selectionStart, target.selectionEnd)
    },
    [place, botId],
  )

  const clear = useCallback(() => {
    clearBotDraft(place, botId)
  }, [place, botId])

  const updateText = useCallback(
    (next: string) => {
      const element = textareaRef.current
      setBotDraft(place, botId, {
        text: next,
        selectionStart: element?.selectionStart,
        selectionEnd: element?.selectionEnd,
      })
    },
    [place, botId],
  )

  return {
    text: draft.text,
    clear,
    updateText,
    textareaRef,
    syncSelection,
    textareaProps: {
      ref: textareaRef,
      value: draft.text,
      onChange: handleChange,
      onSelect: syncSelection,
      onKeyUp: syncSelection,
      onMouseUp: syncSelection,
    },
  }
}
