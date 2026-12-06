import { closeSession } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { placesStore, subtreeSize, type SessionKey } from "@/state/places"

export type CloseRequest = { key: SessionKey; name: string; sessions: number }

export const closeRequestStore = createStore<CloseRequest | null>(null)

export function requestClose(key: SessionKey) {
  const { sessions } = placesStore.get()
  const entry = sessions.get(key)
  if (!entry) return
  closeRequestStore.set({ key, name: entry.session.name, sessions: subtreeSize(sessions, key) })
}

export async function confirmClose(key: SessionKey): Promise<void> {
  const entry = placesStore.get().sessions.get(key)
  if (entry) await closeSession(entry.place, entry.session.id)
}
