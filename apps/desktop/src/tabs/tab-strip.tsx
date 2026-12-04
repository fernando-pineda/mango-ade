import { DropdownMenu, IconButton, Stack, ThreadTabs, type DropdownMenuEntry, type ThreadTabStatus } from "rift-ds"

import { newTerminalTab } from "@/actions"
import { tabId, tabsOf, TERMINALS, type Tab } from "@/layout/tabs"
import { closeDisplayTab } from "@/lib/ipc"
import { report } from "@/lib/report"
import { ProgramIcon } from "@/sidebar/programs"
import { indicatorState } from "@/sidebar/session-row"
import type { IndicatorState } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import { displaysOf, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { closeTab, openBrowserTab, selectTab, workspaceStore } from "@/state/workspace"
import { browserTitlesStore, clearBrowserTitle } from "@/tabs/browser-titles"

import "./tabs.css"

const ICON = 14

const STATUS: Record<IndicatorState, ThreadTabStatus> = {
  working: "working",
  waiting: "waiting",
  unseen: "unread",
  done: "idle",
  idle: "idle",
}

function tabLabel(
  tab: Tab,
  agentKey: SessionKey,
  entry: SessionEntry | undefined,
  titles: ReadonlyMap<string, string>,
): string {
  if (tab.kind === "browser") {
    const title = titles.get(tabId(tab))
    if (title) return title
    return tab.session === agentKey || !entry ? "New tab" : entry.session.name
  }
  return entry?.session.name ?? tab.session
}

export function AgentTabStrip() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const stored = workspaceStore.use((workspace) => (workspace.active === null ? undefined : workspace.tabs[workspace.active]))
  const seen = workspaceStore.use((workspace) => workspace.seen)
  const sessions = placesStore.use((state) => state.sessions)
  const displays = placesStore.use((state) => state.displays)
  const titles = browserTitlesStore.use((state) => state)
  if (active === null) return null
  const canBrowse = displaysOf(displays)(active)
  const tabs = tabsOf(stored, displaysOf(displays))
  const agent = sessions.get(active)
  const statusOf = (entry: SessionEntry, key: SessionKey) =>
    STATUS[indicatorState(entry, entry.session.lastActivityMs > (seen[key] ?? 0))]
  const select = (id: string) => {
    selectTab(active, id)
  }
  const close = (id: string) => {
    const tab = tabs.open.find((candidate) => tabId(candidate) === id)
    if (!tab) return
    const entry = sessions.get(tab.session)
    if (tab.kind === "terminal" && entry) {
      requestClose(tab.session)
      return
    }
    closeTab(active, id)
    if (tab.kind !== "browser") return
    clearBrowserTitle(id)
    if (tab.tab !== undefined && entry) {
      closeDisplayTab({ kind: "session", place: entry.place, session: entry.session.id, tab: tab.tab }).catch(report)
    }
  }
  const newTab: DropdownMenuEntry[] = [
    {
      label: "New terminal",
      icon: "terminal",
      onClick: () => {
        newTerminalTab(active).catch(report)
      },
    },
    ...(canBrowse
      ? [
          {
            label: "New browser tab",
            icon: "language",
            onClick: () => {
              openBrowserTab(active)
            },
          },
        ]
      : []),
  ]
  return (
    <Stack className="tab-strip" data-tab-strip direction="row" gap="100">
      <ThreadTabs
        activeId={tabs.active}
        aria-label="Agent"
        className="tab-strip-terminal"
        tabs={[
          {
            id: TERMINALS,
            label: agent?.session.name ?? active,
            icon: <ProgramIcon program={agent?.session.program ?? null} size={ICON} />,
            status: agent ? statusOf(agent, active) : undefined,
          },
        ]}
        onTabSelect={select}
      />
      <ThreadTabs
        key={active}
        activeId={tabs.active}
        aria-label="Open tabs"
        className="tab-strip-open"
        closeLabel="Close tab"
        tabs={tabs.open.map((tab) => {
          const entry = sessions.get(tab.session)
          return {
            id: tabId(tab),
            label: tabLabel(tab, active, entry, titles),
            icon: tab.kind === "browser" ? "language" : <ProgramIcon program={entry?.session.program ?? null} size={ICON} />,
            status: tab.kind === "terminal" && entry ? statusOf(entry, tab.session) : undefined,
          }
        })}
        onTabClose={close}
        onTabSelect={select}
      />
      <DropdownMenu
        items={newTab}
        size="compact"
        trigger={<IconButton icon="add" label="New tab" size="compact" variant="tertiary" />}
      />
    </Stack>
  )
}
