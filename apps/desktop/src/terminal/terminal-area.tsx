import { useEffect } from "react"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { dividers, panes, rects } from "@/layout/tree"
import { PALETTE_SHORTCUT } from "@/shortcuts"
import { draggedSession } from "@/state/drag"
import { placesStore } from "@/state/places"
import { focusPane, markSeen, workspaceStore, type AgentLayout } from "@/state/workspace"

import { PaneDropZone } from "./pane-drop-zone"
import { PaneMenu } from "./pane-menu"
import { SplitHandle } from "./split-view"
import { TerminalPane } from "./terminal-pane"

function percent(value: number): string {
  return `${String(value * 100)}%`
}

const FULL = { x: 0, y: 0, width: 1, height: 1 }

function EmptyState() {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 text-muted-foreground">
      <TerminalIcon size={28} />
      <p>Open an agent from the sidebar, or press {PALETTE_SHORTCUT}.</p>
    </div>
  )
}

function useMarkSeen(agent: AgentLayout | undefined) {
  const sessions = placesStore.use((state) => state.sessions)
  useEffect(() => {
    if (!agent) return
    const visible = agent.zoomed === null ? panes(agent.layout) : panes(agent.layout).filter((pane) => pane.id === agent.zoomed)
    for (const pane of visible) {
      const entry = sessions.get(pane.session)
      if (entry) markSeen(pane.session, entry.session.lastActivityMs)
    }
  }, [agent, sessions])
}

export function TerminalArea() {
  const agent = workspaceStore.use((workspace) =>
    workspace.active === null ? undefined : workspace.layouts[workspace.active],
  )
  const sessions = placesStore.use((state) => state.sessions)
  const dragging = draggedSession.use((key) => key !== null)
  useMarkSeen(agent)

  if (!agent) return <EmptyState />
  const placed = rects(agent.layout)
  const all = panes(agent.layout)
  const lastPane = all.length === 1
  return (
    <div className="relative size-full overflow-hidden">
      {all.map((pane) => {
        const entry = sessions.get(pane.session)
        const hidden = agent.zoomed !== null && agent.zoomed !== pane.id
        const rect = agent.zoomed === pane.id ? FULL : (placed.get(pane.id) ?? FULL)
        const focused = agent.focused === pane.id
        return (
          <div
            key={pane.id}
            className="absolute border border-transparent data-[focused=true]:border-primary/50"
            data-focused={focused && !lastPane}
            data-pane={pane.id}
            data-pane-session={pane.session}
            hidden={hidden}
            style={{ left: percent(rect.x), top: percent(rect.y), width: percent(rect.width), height: percent(rect.height) }}
            onPointerDown={() => {
              focusPane(pane.id)
            }}
          >
            <PaneMenu lastPane={lastPane} paneId={pane.id} zoomed={agent.zoomed === pane.id}>
              {entry ? (
                <TerminalPane focused={focused} place={entry.place} session={entry.session.id} />
              ) : (
                <div className="flex size-full items-center justify-center text-muted-foreground">Waiting for session</div>
              )}
            </PaneMenu>
            {dragging && !hidden ? <PaneDropZone paneId={pane.id} /> : null}
          </div>
        )
      })}
      {agent.zoomed === null ? dividers(agent.layout).map((divider) => <SplitHandle key={divider.splitId} divider={divider} />) : null}
    </div>
  )
}
