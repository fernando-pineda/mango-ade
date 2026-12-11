import { createStore } from "@/lib/store"

export type ShaderStatus = { state: "live" | "fallback" | "unsupported" } | { state: "error"; message: string; usingLastGood: boolean }

export function shaderStatusKey(page: number | null, id: string): string {
  return (page === null ? "instance" : String(page)) + ":" + id
}

export const shaderStatusStore = createStore<ReadonlyMap<string, ShaderStatus>>(new Map())

export function setShaderStatus(id: string, status: ShaderStatus | null) {
  const current = shaderStatusStore.get()
  const previous = current.get(id)
  if (status === null ? previous === undefined : JSON.stringify(previous) === JSON.stringify(status)) return
  const next = new Map(current)
  if (status === null) next.delete(id)
  else next.set(id, status)
  shaderStatusStore.set(next)
}
