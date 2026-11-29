import { createStore } from "@/lib/store"
import type { SessionKey } from "@/state/places"

export const draggedSession = createStore<SessionKey | null>(null)
