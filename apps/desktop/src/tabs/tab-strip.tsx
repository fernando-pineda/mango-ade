import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { XIcon } from "@/components/animate-ui/icons/x"
import { newTerminalTab } from "@/actions"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { NewSessionMenuItem } from "@/dialogs/new-session-menu"
import { HaloTabs, HaloTabsIndicator, HaloTabsList, HaloTabsTrigger } from "@/components/ui/halo-tabs"
import { tabId, tabsOf, TERMINALS, type Tab } from "@/layout/tabs"
import { closeDisplayTab } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
import { ProgramIcon } from "@/sidebar/programs"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import { displaysOf, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { closeTab, openBrowserTab, selectTab, workspaceStore } from "@/state/workspace"
import { browserTitlesStore, clearBrowserTitle } from "@/tabs/browser-titles"

const ICON = 14
const TRIGGER = "group/tab h-8 min-h-8 shrink-0 gap-2 px-2.5 py-0 text-[13px]"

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
  return (
    <HaloTabs
      className="shrink-0"
      value={tabs.active}
      onValueChange={(value) => {
        selectTab(active, String(value))
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/50 px-2" data-tab-strip>
        <HaloTabsList className="h-full w-auto min-w-0 gap-1 overflow-x-auto border-b-0 pb-0 [scrollbar-width:none]">
          <HaloTabsTrigger className={TRIGGER} data-tab={TERMINALS} nativeButton={false} render={<div />} value={TERMINALS}>
            <ProgramIcon program={agent?.session.program ?? null} size={ICON} />
            <span className="max-w-48 truncate">{agent?.session.name ?? active}</span>
            {agent ? (
              <StateIndicator state={indicatorState(agent, agent.session.lastActivityMs > (seen[active] ?? 0))} />
            ) : null}
          </HaloTabsTrigger>
          {tabs.open.map((tab) => {
            const id = tabId(tab)
            const entry = sessions.get(tab.session)
            const isActive = tabs.active === id
            return (
              <HaloTabsTrigger key={id} className={TRIGGER} data-tab={id} nativeButton={false} render={<div />} value={id}>
                {tab.kind === "browser" ? (
                  <GlobeIcon size={ICON} />
                ) : (
                  <ProgramIcon program={entry?.session.program ?? null} size={ICON} />
                )}
                <span className="max-w-48 truncate">{tabLabel(tab, active, entry, titles)}</span>
                {tab.kind === "terminal" && entry ? (
                  <StateIndicator state={indicatorState(entry, entry.session.lastActivityMs > (seen[tab.session] ?? 0))} />
                ) : null}
                <button
                  aria-label="Close tab"
                  className={cn(
                    "flex size-4 items-center justify-center rounded text-muted-foreground transition-opacity duration-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100",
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
                  <XIcon size={12} />
                </button>
              </HaloTabsTrigger>
            )
          })}
          <HaloTabsIndicator className="bottom-0" />
        </HaloTabsList>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label="New tab"
                className="shrink-0 text-muted-foreground hover:text-foreground"
                size="icon-xs"
                type="button"
                variant="ghost"
              />
            }
          >
            <PlusIcon size={13} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" sideOffset={6}>
            <NewSessionMenuItem kind="agent" />
            <DropdownMenuItem
              onClick={() => {
                newTerminalTab(active).catch(report)
              }}
            >
              <TerminalIcon size={ICON} />
              New terminal
            </DropdownMenuItem>
            {canBrowse ? (
              <DropdownMenuItem
                onClick={() => {
                  openBrowserTab(active)
                }}
              >
                <GlobeIcon size={ICON} />
                New browser tab
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </HaloTabs>
  )
}