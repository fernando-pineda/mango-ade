import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type View = "terminals" | "files" | "bots" | "vault" | "settings" | "desktop"

export const viewStore = createStore<View>("terminals")

export type SettingsSection = "skill" | "machines" | "agents" | "providers" | "notifications" | "updates" | "usage" | "mods"

export const settingsSectionStore = createStore<SettingsSection>("skill")

export type VaultRequest = { place: PlaceId; name: string }

export const vaultRequestStore = createStore<VaultRequest | null>(null)
