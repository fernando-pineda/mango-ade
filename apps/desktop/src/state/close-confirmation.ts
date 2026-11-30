import * as v from "valibot"

import { closeSession } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"
import { report } from "@/lib/report"
import { placesStore, subtreeSize, type SessionKey } from "@/state/places"

const STORAGE_KEY = "mango.confirm-close.v1"

export type CloseRequest = { key: SessionKey; name: string; sessions: number }

export const confirmCloseStore = createStore<boolean>(loadStored(STORAGE_KEY, v.boolean(), true), (next) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
})

export const closeRequestStore = createStore<CloseRequest | null>(null)

async function closeTree(key: SessionKey): Promise<void> {
  const entry = placesStore.get().sessions.get(key)
  if (entry) await closeSession(entry.place, entry.session.id)
}

export function requestClose(key: SessionKey) {
  const { sessions } = placesStore.get()
  const entry = sessions.get(key)
  if (!entry) return
  if (confirmCloseStore.get()) closeRequestStore.set({ key, name: entry.session.name, sessions: subtreeSize(sessions, key) })
  else closeTree(key).catch(report)
}

export async function confirmClose(key: SessionKey, dontShowAgain: boolean): Promise<void> {
  await closeTree(key)
  if (dontShowAgain) confirmCloseStore.set(false)
}
