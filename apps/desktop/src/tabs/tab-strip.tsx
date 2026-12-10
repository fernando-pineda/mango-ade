import { RiAddLine, RiCloseLine, RiGlobalLine, RiTerminalBoxLine } from "@remixicon/react"
import type { ReactNode } from "react"

import { newTerminalTab } from "@/actions"
import { Button } from "@/components/base/buttons/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { NewSessionMenuItem } from "@/dialogs/new-session-menu"
import { tabId, tabsOf, TERMINALS, type Tab } from "@/layout/tabs"
import { closeDisplayTab } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"
import { ProgramIcon } from "@/sidebar/programs"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import { displaysOf, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { closeTab, openBrowserTab, selectTab, workspaceStore } from "@/state/workspace"
import { browserTitlesStore, clearBrowserTitle } from "@/tabs/browser-titles"

const ICON = 14
const TRIGGER =
  "group/tab flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-2lg px-2.5 text-body-2-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring"

function TabButton({ id, selected, onSelect, children }: { id: string; selected: boolean; onSelect: (id: string) => void; children: ReactNode }) {
  return (
    <div
      aria-selected={selected}
      className={cx(TRIGGER, selected ? "bg-background-primary-default text-text-primary shadow-xs" : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary")}
      data-tab={id}
      role="tab"
      tabIndex={selected ? 0 : -1}
      onClick={() => {
        onSelect(id)
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        onSelect(id)
      }}
    >
      {children}
    </div>
  )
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
  const select = (id: string) => {
    selectTab(active, id)
  }
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 px-2" data-tab-strip>
      <div
        aria-label="Tabs"
        className="flex h-full min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        role="tablist"
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
          const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
          const current = tabs.findIndex((tab) => tab.contains(document.activeElement))
          if (current === -1) return
          event.preventDefault()
          const step = event.key === "ArrowRight" ? 1 : -1
          tabs[(current + step + tabs.length) % tabs.length]?.focus()
        }}
      >
        <TabButton id={TERMINALS} selected={tabs.active === TERMINALS} onSelect={select}>
          <ProgramIcon program={agent?.session.program ?? null} size={ICON} />
          <span className="max-w-48 truncate">{agent?.session.name ?? active}</span>
          {agent ? (
            <StateIndicator state={indicatorState(agent, agent.session.lastActivityMs > (seen[active] ?? 0))} />
          ) : null}
        </TabButton>
        {tabs.open.map((tab) => {
          const id = tabId(tab)
          const entry = sessions.get(tab.session)
          const isActive = tabs.active === id
          return (
            <TabButton key={id} id={id} selected={isActive} onSelect={select}>
              {tab.kind === "browser" ? (
                <RiGlobalLine size={ICON} />
              ) : (
                <ProgramIcon program={entry?.session.program ?? null} size={ICON} />
              )}
              <span className="max-w-48 truncate">{tabLabel(tab, active, entry, titles)}</span>
              {tab.kind === "terminal" && entry ? (
                <StateIndicator state={indicatorState(entry, entry.session.lastActivityMs > (seen[tab.session] ?? 0))} />
              ) : null}
              <button
                aria-label="Close tab"
                className={cx(
                  "flex size-4 items-center justify-center rounded-full text-text-secondary transition-opacity duration-100 hover:bg-background-tertiary-default hover:text-text-primary focus-visible:opacity-100",
                  isActive ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
                )}
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  if (tab.kind === "terminal" && sessions.has(tab.session)) requestClose(tab.session)
                  else {
                    closeTab(active, id)
                    if (tab.kind === "browser") {
                      clearBrowserTitle(id)
                      if (tab.tab !== undefined && entry) {
                        closeDisplayTab({ kind: "session", place: entry.place, session: entry.session.id, tab: tab.tab }).catch(report)
                      }
                    }
                  }
                }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                }}
              >
                <RiCloseLine size={12} />
              </button>
            </TabButton>
          )
        })}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button aria-label="New tab" className="shrink-0" iconOnly leadingIcon={RiAddLine} size="small" variant="quiet" />}
        />
        <DropdownMenuContent align="start" sideOffset={6}>
          <NewSessionMenuItem kind="agent" />
          <DropdownMenuItem
            onClick={() => {
              newTerminalTab(active).catch(report)
            }}
          >
            <RiTerminalBoxLine size={ICON} />
            New terminal
          </DropdownMenuItem>
          {canBrowse ? (
            <DropdownMenuItem
              onClick={() => {
                openBrowserTab(active)
              }}
            >
              <RiGlobalLine size={ICON} />
              New browser tab
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}