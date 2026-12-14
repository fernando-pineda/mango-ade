import { keepAwakeSet, keepAwakeStatus, type KeepAwakeStatus } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type KeepAwake = KeepAwakeStatus & { pending: boolean }

export const keepAwakeStore = createStore<KeepAwake>({ supported: false, active: false, issue: null, pending: false })

function failed(error: unknown): KeepAwakeStatus["issue"] {
  return { kind: "failed", message: error instanceof Error ? error.message : String(error) }
}

export async function loadKeepAwake() {
  try {
    const status = await keepAwakeStatus()
    if (!keepAwakeStore.get().pending) keepAwakeStore.set({ ...status, pending: false })
  } catch (error) {
    keepAwakeStore.set({ ...keepAwakeStore.get(), issue: failed(error) })
  }
}

export async function toggleKeepAwake() {
  const current = keepAwakeStore.get()
  if (current.pending) return
  keepAwakeStore.set({ ...current, issue: null, pending: true })
  try {
    keepAwakeStore.set({ ...(await keepAwakeSet(!current.active)), pending: false })
  } catch (error) {
    keepAwakeStore.set({ ...keepAwakeStore.get(), issue: failed(error), pending: false })
  }
}
