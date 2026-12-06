import { useState } from "react"

import { createStore } from "@/lib/store"

export type SessionKind = "agent" | "terminal"

export const newSessionStore = createStore<SessionKind | null>(null)

export function useNewSession(): { requested: boolean; kind: SessionKind } {
  const current = newSessionStore.use((value) => value)
  const [kind, setKind] = useState<SessionKind>("agent")
  if (current !== null && current !== kind) setKind(current)
  return { requested: current !== null, kind: current ?? kind }
}
