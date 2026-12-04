import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { flushSync } from "react-dom"
import { EmptyState } from "rift-ds"

import { dividers, panes, rects } from "@/layout/tree"
import { PALETTE_SHORTCUT } from "@/shortcuts"
import { useFileDrop } from "@/files/use-file-drop"
import { draggedSession } from "@/state/drag"
import { placesStore } from "@/state/places"
import { focusPane, markSeen, workspaceStore, type AgentLayout } from "@/state/workspace"

import { PaneDropZone } from "./pane-drop-zone"
import { PaneMenu } from "./pane-menu"
import { FULL, PANE_BORDER_PX, paneBoxes, type Box } from "./pane-grid"
import { percent, SplitHandle } from "./split-view"
import { TerminalPane } from "./terminal-pane"
import "./terminal.css"
import { pasteDropped } from "./warm-terminals"

function paneElementKey(agent: AgentLayout, paneId: string): string {
  return agent.zoomed === paneId ? `${paneId}:zoomed` : paneId
}

function NoAgent() {
  return (
    <EmptyState
      className="terminal-fill"
      description={`Open an agent from the sidebar, or press ${PALETTE_SHORTCUT}.`}
      icon="terminal"
      title="No agent open"
    />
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

function useBox(ref: RefObject<HTMLElement | null>): Box | null {
  const [box, setBox] = useState<Box | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = (width: number, height: number) => {
      if (width === 0 || height === 0) return
      setBox((known) => (known?.width === width && known.height === height ? known : { width, height }))
    }
    const bounds = element.getBoundingClientRect()
    update(bounds.width, bounds.height)
    const observer = new ResizeObserver(([entry]) => {
      if (entry) flushSync(() => {
        update(entry.contentRect.width, entry.contentRect.height)
      })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [ref])
  return box
}

export function TerminalArea() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const agent = workspaceStore.use((workspace) =>
    workspace.active === null ? undefined : workspace.layouts[workspace.active],
  )
  useMarkSeen(agent)
  if (active === null || !agent) return <NoAgent />
  return <PaneArea active={active} agent={agent} />
}

function PaneArea({ active, agent }: { active: string; agent: AgentLayout }) {
  const sessions = placesStore.use((state) => state.sessions)
  const dragging = draggedSession.use((key) => key !== null)
  const area = useRef<HTMLDivElement>(null)
  const box = useBox(area)
  const placed = rects(agent.layout)
  const boxes = box ? paneBoxes(agent.layout, agent.zoomed, box) : new Map<string, Box>()
  const all = panes(agent.layout)
  const lastPane = all.length === 1
  const visible = agent.zoomed === null ? all : all.filter((pane) => pane.id === agent.zoomed)
  const keys = visible.map((pane) => paneElementKey(agent, pane.id)).join(" ")
  const [seen, setSeen] = useState({ active, keys })
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  if (seen.keys !== keys || seen.active !== active) {
    const known = new Set(seen.keys.split(" "))
    setEntering(seen.active === active ? new Set(keys.split(" ").filter((key) => !known.has(key))) : new Set())
    setSeen({ active, keys })
  }
  const dropSession = useFileDrop("data-pane-session", (paths, key) => {
    pasteDropped(key, paths)
  })
  return (
    <div ref={area} className="terminal-area">
      <Fragment key={active}>
        {visible.map((pane) => {
          const entry = sessions.get(pane.session)
          const rect = agent.zoomed === pane.id ? FULL : (placed.get(pane.id) ?? FULL)
          const focused = agent.focused === pane.id
          const elementKey = paneElementKey(agent, pane.id)
          return (
            <div
              key={elementKey}
              className="terminal-pane-frame"
              data-entering={entering.has(elementKey) ? "true" : undefined}
              data-file-hover={dropSession === pane.session}
              data-focused={focused && !lastPane}
              data-pane={pane.id}
              data-pane-session={pane.session}
              style={{
                left: percent(rect.x),
                top: percent(rect.y),
                width: percent(rect.width),
                height: percent(rect.height),
                borderWidth: PANE_BORDER_PX,
              }}
              onPointerDown={() => {
                focusPane(pane.id)
              }}
            >
              <PaneMenu
                agentKey={active}
                lastPane={lastPane}
                paneId={pane.id}
                session={pane.session}
                zoomed={agent.zoomed === pane.id}
              >
                {entry ? (
                  <TerminalPane
                    focused={focused}
                    box={boxes.get(pane.id)}
                    place={entry.place}
                    session={entry.session.id}
                  />
                ) : (
                  <EmptyState className="terminal-fill" icon="hourglass_empty" size="compact" title="Waiting for session" />
                )}
              </PaneMenu>
              {dragging ? <PaneDropZone paneId={pane.id} /> : null}
            </div>
          )
        })}
      </Fragment>
      {agent.zoomed === null ? dividers(agent.layout).map((divider) => <SplitHandle key={divider.splitId} divider={divider} />) : null}
    </div>
  )
}
