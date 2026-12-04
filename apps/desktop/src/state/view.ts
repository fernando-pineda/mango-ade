import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type View = "terminals" | "files" | "bots" | "vault" | "settings"

export const viewStore = createStore<View>("terminals")

export type SettingsSection = "appearance" | "skill" | "machines" | "agents" | "providers" | "voice" | "dictation" | "notifications" | "updates" | "usage" | "mods"

export const settingsSectionStore = createStore<SettingsSection>("skill")

export type VaultRequest = { place: PlaceId; name: string }

export const vaultRequestStore = createStore<VaultRequest | null>(null)
