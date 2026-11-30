import { AirplayIcon } from "@/components/animate-ui/icons/airplay"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { XIcon } from "@/components/animate-ui/icons/x"
import { HaloTabs, HaloTabsIndicator, HaloTabsList, HaloTabsTrigger } from "@/components/ui/halo-tabs"
import { tabId, tabsOf, TERMINALS, type Tab } from "@/layout/tabs"
import { ProgramIcon } from "@/sidebar/programs"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { closeTab, selectTab, workspaceStore } from "@/state/workspace"

const ICON = 14
const TRIGGER = "h-8 min-h-8 gap-2 px-2.5 py-0 text-[13px]"

function label(tab: Tab, agentKey: SessionKey, entry: SessionEntry | undefined): string {
  const kind = tab.kind === "display" ? "Display" : "Browser"
  return tab.session === agentKey || !entry ? kind : `${kind} · ${entry.session.name}`
}

export function AgentTabStrip() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const stored = workspaceStore.use((workspace) => (workspace.active === null ? undefined : workspace.tabs[workspace.active]))
  const seen = workspaceStore.use((workspace) => (workspace.active === null ? 0 : (workspace.seen[workspace.active] ?? 0)))
  const sessions = placesStore.use((state) => state.sessions)
  if (active === null) return null
  const tabs = tabsOf(stored, active)
  const agent = sessions.get(active)
  return (
    <HaloTabs
      className="shrink-0"
      value={tabs.active}
      onValueChange={(value) => {
        selectTab(active, String(value))
      }}
    >
      <HaloTabsList className="h-10 gap-1 px-2" data-tab-strip>
        <HaloTabsTrigger className={TRIGGER} data-tab={TERMINALS} nativeButton={false} render={<div />} value={TERMINALS}>
          <ProgramIcon program={agent?.session.program ?? null} size={ICON} />
          <span className="max-w-48 truncate">{agent?.session.name ?? active}</span>
          {agent ? (
            <StateIndicator state={indicatorState(agent, agent.session.lastActivityMs > seen)} />
          ) : null}
        </HaloTabsTrigger>
        {tabs.open.map((tab) => {
          const id = tabId(tab)
          return (
            <HaloTabsTrigger key={id} className={TRIGGER} data-tab={id} nativeButton={false} render={<div />} value={id}>
              {tab.kind === "display" ? <AirplayIcon size={ICON} /> : <GlobeIcon size={ICON} />}
              <span className="max-w-48 truncate">{label(tab, active, sessions.get(tab.session))}</span>
              {tabs.active === id ? (
                <button
                  aria-label="Close tab"
                  className="flex size-4 items-center justify-center rounded text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground"
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeTab(active, id)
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
    </HaloTabs>
  )
}
