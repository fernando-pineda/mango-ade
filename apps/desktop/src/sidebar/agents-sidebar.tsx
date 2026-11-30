import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"
import * as v from "valibot"

import { closeTree } from "@/actions"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { LayoutDashboardIcon } from "@/components/animate-ui/icons/layout-dashboard"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { MangoLogo } from "@/components/brand/mango-logo"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { useNow } from "@/lib/clock"
import type { PlaceSnapshot } from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
import { draggedSession } from "@/state/drag"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore, type View } from "@/state/view"
import { openSession, placeSession, workspaceStore } from "@/state/workspace"

import { sectionOf, sidebarRows, type Section, type SidebarRow } from "./rows"
import { HostStatsLine } from "./host-stats"
import { SessionRow } from "./session-row"

const edgeSchema = v.picklist(["left", "right", "up", "down"])

const SECTION_HEIGHT = 28
const ROW_HEIGHT = 28
const DRAG_THRESHOLD_PX = 4

function startRowGesture(event: React.PointerEvent, entry: SessionEntry) {
  if (event.button !== 0) return
  const startX = event.clientX
  const startY = event.clientY
  let dragging = false
  const move = (moved: PointerEvent) => {
    if (!dragging && Math.hypot(moved.clientX - startX, moved.clientY - startY) >= DRAG_THRESHOLD_PX) {
      dragging = true
      draggedSession.set(entry.key)
    }
  }
  const up = (released: PointerEvent) => {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", up)
    window.removeEventListener("pointercancel", up)
    draggedSession.set(null)
    if (!dragging) {
      if (released.type === "pointerup") openSession(entry.agentKey, entry.key)
      return
    }
    const target = document.elementFromPoint(released.clientX, released.clientY)
    const zone = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-drop-edge]") : null
    const paneId = zone?.dataset.dropPane
    const edge = v.safeParse(edgeSchema, zone?.dataset.dropEdge)
    if (paneId !== undefined && edge.success) placeSession(paneId, edge.output, entry.key)
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", up)
  window.addEventListener("pointercancel", up)
}

function rowKey(row: SidebarRow): string {
  return row.kind === "section" ? row.section : row.entry.key
}

function placeDot(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "bg-emerald-400"
    case "connecting":
    case "lost":
      return "bg-primary"
    case "unreachable":
      return "bg-muted-foreground"
    case "mismatch":
    case "unsupported":
    case "invalid":
      return "bg-destructive"
  }
}

function placeText(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "connected"
    case "connecting":
      return "connecting"
    case "lost":
      return "reconnecting"
    case "unreachable":
      return snapshot.place === "local" ? "not running" : "unreachable"
    case "mismatch":
      return "needs update"
    case "unsupported":
      return "no sessions"
    case "invalid":
      return "config error"
  }
}

function NavItem({ icon, label, view }: { icon: React.ReactNode; label: string; view: View }) {
  const active = viewStore.use((current) => current === view)
  return (
    <button
      className={cn(
        "flex h-8 items-center gap-2 rounded-md px-2 text-left transition-colors duration-150 hover:bg-accent hover:text-foreground",
        active ? "bg-accent text-foreground" : "text-muted-foreground",
      )}
      data-nav={view}
      type="button"
      onClick={() => {
        viewStore.set(active ? "terminals" : view)
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

export function AgentsSidebar({ onNewAgent }: { onNewAgent: () => void }) {
  const { places, sessions } = placesStore.use((state) => state)
  const pinnedList = workspaceStore.use((workspace) => workspace.pinned)
  const collapsedList = workspaceStore.use((workspace) => workspace.collapsed)
  const seen = workspaceStore.use((workspace) => workspace.seen)
  const active = workspaceStore.use((workspace) => workspace.active)
  const now = useNow()
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const rows = useMemo(() => sidebarRows(sessions.values(), pinned, collapsed), [sessions, pinned, collapsed])
  const rowKeys = useMemo(() => new Set(rows.map(rowKey)), [rows])
  const [shownKeys, setShownKeys] = useState(rowKeys)
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  if (shownKeys !== rowKeys) {
    setEntering(new Set([...rowKeys].filter((key) => !shownKeys.has(key))))
    setShownKeys(rowKeys)
  }
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.kind === "section" ? SECTION_HEIGHT : ROW_HEIGHT),
    overscan: 8,
  })

  const sectionFor = (entry: SessionEntry): Section => {
    const agent = sessions.get(entry.agentKey) ?? entry
    return sectionOf(agent.session, pinned.has(agent.key))
  }

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r bg-sidebar">
      <div
        className={cn(
          "flex shrink-0 items-center gap-2 pr-3",
          IS_MAC
            ? "h-[calc(40px/var(--app-zoom,1))] pl-[calc(84px/var(--app-zoom,1))] transition-[padding] duration-200 in-data-fullscreen:pl-3 motion-reduce:transition-none"
            : "h-10 pl-3",
        )}
        data-brand="mango"
        data-tauri-drag-region
      >
        <MangoLogo className="pointer-events-none h-5 w-auto" />
        <span className="pointer-events-none text-[15px] font-semibold">Mango</span>
      </div>
      <nav className="flex shrink-0 flex-col px-1.5 pb-1">
        {places.some((snapshot) => snapshot.place === "host") ? (
          <NavItem icon={<LayoutDashboardIcon animateOnHover size={14} />} label="Dashboard" view="dashboard" />
        ) : null}
        <NavItem icon={<KeyIcon animateOnHover size={14} />} label="Vault" view="vault" />
      </nav>
      <header className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="font-medium">Agents</span>
        <button
          aria-label="New agent"
          className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          type="button"
          onClick={onNewAgent}
        >
          <PlusIcon animateOnHover size={14} />
        </button>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-1.5">
        {rows.length === 0 ? <p className="px-2 py-3 text-muted-foreground">No sessions yet.</p> : null}
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index]
            if (!row) return null
            const key = rowKey(row)
            return (
              <div
                key={key}
                className="absolute inset-x-0 top-0 transition-transform duration-150 ease-out motion-reduce:transition-none"
                style={{ height: item.size, transform: `translateY(${String(item.start)}px)` }}
              >
                {row.kind === "section" ? (
                  <div
                    className="flex h-full items-end justify-between px-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
                    data-section={row.section}
                  >
                    <span>{row.title}</span>
                    <span className="tabular-nums">{row.count}</span>
                  </div>
                ) : (
                  <ContextMenu>
                    <ContextMenuTrigger className="h-full">
                      <SessionRow
                        collapsed={row.collapsed}
                        depth={row.depth}
                        entering={entering.has(key)}
                        entry={row.entry}
                        hasChildren={row.hasChildren}
                        now={now}
                        pinned={pinned.has(row.entry.key)}
                        section={sectionFor(row.entry)}
                        selected={active === row.entry.key}
                        unseen={row.entry.session.lastActivityMs > (seen[row.entry.key] ?? 0)}
                        onPointerDown={(event) => {
                          startRowGesture(event, row.entry)
                        }}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem
                        variant="destructive"
                        onClick={() => void closeTree(row.entry.key).catch(report)}
                      >
                        {row.hasChildren ? "Close with its sessions" : "Close"}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <footer className="flex shrink-0 flex-col gap-1 border-t px-3 py-2 text-[11px] text-muted-foreground">
        {places.map((snapshot) => (
          <div key={snapshot.place} className="flex items-center gap-2" data-place={snapshot.place} data-status={snapshot.status.kind}>
            <span className={cn("size-1.5 rounded-full", placeDot(snapshot))} />
            <span className="text-foreground">{snapshot.label}</span>
            <span>{placeText(snapshot)}</span>
          </div>
        ))}
        <HostStatsLine connected={places.some((snapshot) => snapshot.place === "host" && snapshot.status.kind === "connected")} />
      </footer>
    </aside>
  )
}
