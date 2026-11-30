import type { PasteProgress } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import type { SessionKey } from "@/state/places"

export type PasteState =
  | { kind: "uploading"; progress: PasteProgress; token: number }
  | { kind: "failed"; reason: string; token: number }

const FAILURE_VISIBLE_MS = 6000

export const pasteStore = createStore<ReadonlyMap<SessionKey, PasteState>>(new Map())

let nextToken = 0

function show(key: SessionKey, state: PasteState) {
  pasteStore.set(new Map(pasteStore.get()).set(key, state))
}

function clearOwn(key: SessionKey, token: number) {
  if (pasteStore.get().get(key)?.token !== token) return
  const remaining = new Map(pasteStore.get())
  remaining.delete(key)
  pasteStore.set(remaining)
}

export async function runPaste(
  key: SessionKey,
  start: (onProgress: (progress: PasteProgress) => void) => Promise<string>,
  insert: (text: string) => void,
): Promise<void> {
  nextToken += 1
  const token = nextToken
  let settled = false
  let text: string
  try {
    text = await start((progress) => {
      if (!settled) show(key, { kind: "uploading", progress, token })
    })
  } catch (error) {
    settled = true
    show(key, { kind: "failed", reason: String(error), token })
    setTimeout(() => {
      clearOwn(key, token)
    }, FAILURE_VISIBLE_MS)
    return
  }
  settled = true
  clearOwn(key, token)
  if (text !== "") insert(text)
}
