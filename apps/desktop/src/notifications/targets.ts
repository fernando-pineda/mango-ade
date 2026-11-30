import { createStore } from "@/lib/store"
import type { SessionKey } from "@/state/places"

export const quickReplyStore = createStore<SessionKey | null>(null)

export const timelineStore = createStore<SessionKey | null>(null)
