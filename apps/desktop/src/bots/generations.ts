import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { botGallery, type GenerationDto } from "./ipc"
import { botKey } from "./store"

export type Gallery = { items: readonly GenerationDto[]; status: "loading" | "ready" | "error"; error: string | null }

export const galleriesStore = createStore<ReadonlyMap<string, Gallery>>(new Map())

const loads = new Map<string, number>()

function patch(key: string, change: (previous: Gallery | undefined) => Gallery | undefined): void {
  const previous = galleriesStore.get().get(key)
  const next = change(previous)
  if (next === previous || next === undefined) return
  galleriesStore.set(new Map(galleriesStore.get()).set(key, next))
}

function newestFirst(items: readonly GenerationDto[]): GenerationDto[] {
  return [...items].sort((a, b) => b.id - a.id)
}

export async function loadGallery(place: PlaceId, bot: number): Promise<void> {
  const key = botKey(place, bot)
  const load = (loads.get(key) ?? 0) + 1
  loads.set(key, load)
  patch(key, (previous) => ({ items: previous?.items ?? [], status: previous?.status === "ready" ? "ready" : "loading", error: null }))
  try {
    const items = await botGallery(place, bot)
    if (loads.get(key) === load) patch(key, () => ({ items: newestFirst(items), status: "ready", error: null }))
  } catch (failure) {
    if (loads.get(key) === load) patch(key, (previous) => ({ items: previous?.items ?? [], status: "error", error: String(failure) }))
  }
}

export function upsertGallery(place: PlaceId, bot: number, generation: GenerationDto): void {
  patch(botKey(place, bot), (previous) => {
    if (previous === undefined) return undefined
    const rest = previous.items.filter((item) => item.id !== generation.id)
    return { ...previous, items: newestFirst([...rest, generation]) }
  })
}

export function dropFromGallery(place: PlaceId, bot: number, id: number): void {
  patch(botKey(place, bot), (previous) => {
    if (previous === undefined || !previous.items.some((item) => item.id === id)) return previous
    return { ...previous, items: previous.items.filter((item) => item.id !== id) }
  })
}

export function useGallery(place: PlaceId, bot: number): Gallery | undefined {
  return galleriesStore.use((galleries) => galleries.get(botKey(place, bot)))
}
