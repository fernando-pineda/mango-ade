import { createStore } from "@/lib/store"

export type View = "terminals" | "files" | "vault" | "settings" | "browser"

export const viewStore = createStore<View>("terminals")

export type SettingsSection = "skill" | "machines" | "agents" | "notifications" | "updates" | "mods"

export const settingsSectionStore = createStore<SettingsSection>("skill")
