import { createStore } from "@/lib/store"

export const browserTitlesStore = createStore<ReadonlyMap<string, string>>(new Map())

export function setBrowserTitle(id: string, title: string) {
  const current = browserTitlesStore.get()
  const trimmed = title.trim()
  if (trimmed === "") {
    if (!current.has(id)) return
    const next = new Map(current)
    next.delete(id)
    browserTitlesStore.set(next)
    return
  }
  if (current.get(id) === trimmed) return
  const next = new Map(current)
  next.set(id, trimmed)
  browserTitlesStore.set(next)
}

export function clearBrowserTitle(id: string) {
  setBrowserTitle(id, "")
}