import { AnimatePresence, motion } from "motion/react"
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { flushSync } from "react-dom"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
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
import { pasteDropped } from "./warm-terminals"

const PANE_MOTION = { duration: 0.16, ease: "easeOut" } as const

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

export function useBox(ref: RefObject<HTMLElement | null>): Box | null {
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
  if (active === null || !agent) return <EmptyState />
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
  const structure = all.map((pane) => pane.id).join(" ")
  const dropSession = useFileDrop("data-pane-session", (paths, key) => {
    pasteDropped(key, paths)
  })
  return (
    <div ref={area} className="relative size-full overflow-hidden">
      <AnimatePresence key={active} initial={false}>
      {visible.map((pane) => {
        const entry = sessions.get(pane.session)
        const rect = agent.zoomed === pane.id ? FULL : (placed.get(pane.id) ?? FULL)
        const focused = agent.focused === pane.id
        return (
          <motion.div
            key={agent.zoomed === pane.id ? `${pane.id}:zoomed` : pane.id}
            animate={{ opacity: 1 }}
            className="absolute border-transparent data-[file-hover=true]:border-primary data-[focused=true]:border-primary/50"
            data-file-hover={dropSession === pane.session}
            data-focused={focused && !lastPane}
            data-pane={pane.id}
            data-pane-session={pane.session}
            initial={{ opacity: 0 }}
            layout="position"
            layoutDependency={structure}
            style={{
              left: percent(rect.x),
              top: percent(rect.y),
              width: percent(rect.width),
              height: percent(rect.height),
              borderWidth: PANE_BORDER_PX,
            }}
            transition={PANE_MOTION}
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
                <div className="flex size-full items-center justify-center text-muted-foreground">Waiting for session</div>
              )}
            </PaneMenu>
            {dragging ? <PaneDropZone paneId={pane.id} /> : null}
          </motion.div>
        )
      })}
      </AnimatePresence>
      {agent.zoomed === null ? dividers(agent.layout).map((divider) => <SplitHandle key={divider.splitId} divider={divider} />) : null}
    </div>
  )
}
