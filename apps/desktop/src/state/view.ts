import { createStore } from "@/lib/store"

export type View = "terminals" | "dashboard" | "vault"

export const viewStore = createStore<View>("terminals")
