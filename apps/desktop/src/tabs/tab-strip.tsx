import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { XIcon } from "@/components/animate-ui/icons/x"
import { newTerminalTab } from "@/actions"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { HaloTabs, HaloTabsIndicator, HaloTabsList, HaloTabsTrigger } from "@/components/ui/halo-tabs"
import { isClosable, tabId, tabsOf, TERMINALS, type Tab } from "@/layout/tabs"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
import { ProgramIcon } from "@/sidebar/programs"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import { displaysOf, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { closeTab, openTab, selectTab, workspaceStore } from "@/state/workspace"

const ICON = 14
const TRIGGER = "group/tab h-8 min-h-8 gap-2 px-2.5 py-0 text-[13px]"

function tabLabel(tab: Tab, agentKey: SessionKey, entry: SessionEntry | undefined): string {
  if (tab.kind === "browser") return tab.session === agentKey || !entry ? "Browser" : `Browser · ${entry.session.name}`
  return entry?.session.name ?? tab.session
}

export function AgentTabStrip() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const stored = workspaceStore.use((workspace) => (workspace.active === null ? undefined : workspace.tabs[workspace.active]))
  const seen = workspaceStore.use((workspace) => workspace.seen)
  const sessions = placesStore.use((state) => state.sessions)
  const displays = placesStore.use((state) => state.displays)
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
        <HaloTabsList className="h-full w-auto gap-1 border-b-0 pb-0">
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
                <span className="max-w-48 truncate">{tabLabel(tab, active, entry)}</span>
                {tab.kind === "terminal" && entry ? (
                  <StateIndicator state={indicatorState(entry, entry.session.lastActivityMs > (seen[tab.session] ?? 0))} />
                ) : null}
                {isClosable() ? (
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
                      else closeTab(active, id)
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                    }}
                  >
                    <XIcon size={12} />
                  </button>
                ) : null}
              </HaloTabsTrigger>
            )
          })}
          <HaloTabsIndicator />
        </HaloTabsList>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label="New tab"
                className="text-muted-foreground hover:text-foreground"
                size="icon-xs"
                type="button"
                variant="ghost"
              />
            }
          >
            <PlusIcon size={13} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" sideOffset={6}>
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
                  openTab(active, { kind: "browser", session: active })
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