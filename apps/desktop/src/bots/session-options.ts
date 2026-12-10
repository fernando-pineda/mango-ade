import { createStore } from "@/lib/store"
import type { PlaceId } from "@/lib/ipc"

import { showChatError } from "./chat-store"
import { botSessionOptions, setBotEffort, setBotModel, type SessionOptions } from "./ipc"
import { botKey } from "./store"

export const sessionOptionsStore = createStore<Readonly<Record<string, SessionOptions | undefined>>>({})

const latest = new Map<string, number>()

function issue(place: PlaceId, bot: number): () => boolean {
  const key = botKey(place, bot)
  const sequence = (latest.get(key) ?? 0) + 1
  latest.set(key, sequence)
  return () => latest.get(key) === sequence
}

function put(place: PlaceId, bot: number, options: SessionOptions): void {
  sessionOptionsStore.set({ ...sessionOptionsStore.get(), [botKey(place, bot)]: options })
}

export async function loadSessionOptions(place: PlaceId, bot: number): Promise<void> {
  const current = issue(place, bot)
  try {
    const options = await botSessionOptions(place, bot)
    if (current()) put(place, bot, options)
  } catch {
    return
  }
}

async function choose(
  place: PlaceId,
  bot: number,
  optimistic: Partial<SessionOptions>,
  request: () => Promise<SessionOptions>,
): Promise<void> {
  const shown = sessionOptionsStore.get()[botKey(place, bot)]
  if (shown) put(place, bot, { ...shown, ...optimistic })
  const current = issue(place, bot)
  try {
    const options = await request()
    if (current()) put(place, bot, options)
  } catch (error) {
    showChatError(place, bot, String(error))
    await loadSessionOptions(place, bot)
  }
}

export function chooseModel(place: PlaceId, bot: number, model: string): Promise<void> {
  return choose(place, bot, { model }, () => setBotModel(place, bot, model))
}

export function chooseEffort(place: PlaceId, bot: number, effort: string): Promise<void> {
  return choose(place, bot, { effort }, () => setBotEffort(place, bot, effort))
}
