import { createStore } from "@/lib/store"

export type View = "terminals" | "files" | "vault" | "settings"

export const viewStore = createStore<View>("terminals")
