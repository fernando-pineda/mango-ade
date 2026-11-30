import { createStore } from "@/lib/store"

export type View = "terminals" | "dashboard" | "vault" | "settings"

export const viewStore = createStore<View>("terminals")
