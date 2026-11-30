import { DisplayViewer } from "@/display/display-viewer"
import { tabId, tabsOf } from "@/layout/tabs"
import { displaysOf, placesStore } from "@/state/places"
import { workspaceStore } from "@/state/workspace"

export function useShownTab() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const stored = workspaceStore.use((workspace) => (workspace.active === null ? undefined : workspace.tabs[workspace.active]))
  const displays = placesStore.use((state) => state.displays)
  if (active === null) return null
  const tabs = tabsOf(stored, active, displaysOf(displays))
  return tabs.open.find((tab) => tabId(tab) === tabs.active) ?? null
}

export function ShownTab() {
  const tab = useShownTab()
  const entry = placesStore.use((state) => (tab ? state.sessions.get(tab.session) : undefined))
  if (!tab) return null
  if (!entry) return <div className="flex size-full items-center justify-center text-muted-foreground">Waiting for session</div>
  return <DisplayViewer key={tabId(tab)} browser target={{ kind: "session", place: entry.place, session: entry.session.id }} />
}
