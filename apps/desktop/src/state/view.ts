import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type View = "terminals" | "bots" | "scheduled" | "apps" | "design" | "live-control" | "vault" | "settings"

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
  | "live-control"
  | "voice"

export const settingsSectionStore = createStore<SettingsSection>("appearance")

export type WorkspaceView = Exclude<View, "settings">

export const workspaceViewStore = createStore<WorkspaceView>("terminals")

export type AgentsView = Extract<View, "terminals" | "bots">

export const agentsViewStore = createStore<AgentsView>("terminals")

viewStore.subscribe(() => {
  const view = viewStore.get()
  if (view !== "settings") workspaceViewStore.set(view)
  if (view === "terminals" || view === "bots") agentsViewStore.set(view)
})

export function toggleView(target: View) {
  viewStore.set(viewStore.get() === target ? agentsViewStore.get() : target)
}

export function closeSettings() {
  viewStore.set(workspaceViewStore.get())
}

export type VaultRequest = { place: PlaceId; name: string }

export const vaultRequestStore = createStore<VaultRequest | null>(null)
