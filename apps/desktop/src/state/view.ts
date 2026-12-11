import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type View = "terminals" | "bots" | "tasks" | "apps" | "design" | "vault" | "settings"

export const viewStore = createStore<View>("terminals")

export type SettingsSection =
  | "appearance"
  | "skill"
  | "generative-ui"
  | "machines"
  | "providers"
  | "notifications"
  | "updates"
  | "usage"
  | "mods"

export const settingsSectionStore = createStore<SettingsSection>("appearance")

export type WorkspaceView = Exclude<View, "settings">

export const workspaceViewStore = createStore<WorkspaceView>("terminals")

viewStore.subscribe(() => {
  const view = viewStore.get()
  if (view !== "settings") workspaceViewStore.set(view)
})

export function closeSettings() {
  viewStore.set(workspaceViewStore.get())
}

export type VaultRequest = { place: PlaceId; name: string }

export const vaultRequestStore = createStore<VaultRequest | null>(null)
