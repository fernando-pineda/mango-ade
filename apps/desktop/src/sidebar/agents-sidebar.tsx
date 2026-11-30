import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"
import * as v from "valibot"

import { BotsSection } from "@/bots/bots-section"
import { AirplayIcon } from "@/components/animate-ui/icons/airplay"
import { FolderIcon } from "@/components/animate-ui/icons/folder"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { SettingsIcon } from "@/components/animate-ui/icons/settings"
import { MangoLogo } from "@/components/brand/mango-logo"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { useNow } from "@/lib/clock"
import { IS_MAC } from "@/lib/platform"
import { cn } from "@/lib/utils"
import { ModsMachines } from "@/mods/machines"
import { requestClose } from "@/state/close-confirmation"
import { draggedSession } from "@/state/drag"
import { hasDisplay, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore, type View } from "@/state/view"
import { openSession, openTab, placeSession, togglePin, workspaceStore } from "@/state/workspace"

import { RenameField } from "./rename-field"
import { selectedRowKey, sidebarRows, type SidebarRow } from "./rows"
import { SectionHeader } from "./section-header"
import { ROW_GAP, ROW_HEIGHT, rowClass, SessionRow } from "./session-row"

const edgeSchema = v.picklist(["left", "right", "up", "down"])

const SECTION_HEIGHT = 28
const EMPTY_HEIGHT = 40
const AGENTS_SHARE = "60%"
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

function NavItem({ icon, label, view }: { icon: React.ReactNode; label: string; view: View }) {
  const active = viewStore.use((current) => current === view)
  return (
    <button
      className={cn(rowClass(active, false), "px-2 text-left hover:text-foreground", active ? "text-foreground" : "text-muted-foreground")}
      data-nav={view}
      style={{ height: ROW_HEIGHT }}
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
  const { places, sessions, desktops } = placesStore.use((state) => state)
  const pinnedList = workspaceStore.use((workspace) => workspace.pinned)
  const collapsedList = workspaceStore.use((workspace) => workspace.collapsed)
  const seen = workspaceStore.use((workspace) => workspace.seen)
  const focusedAgent = workspaceStore.use((workspace) =>
    workspace.active === null ? undefined : workspace.layouts[workspace.active],
  )
  const [renaming, setRenaming] = useState<SessionKey | null>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const now = useNow()
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const rows = useMemo(() => sidebarRows(sessions.values(), pinned, collapsed), [sessions, pinned, collapsed])
  const botShown = viewStore.use((current) => current === "bots")
  const selected = useMemo(
    () => (botShown ? null : selectedRowKey(rows, sessions, focusedAgent)),
    [botShown, rows, sessions, focusedAgent],
  )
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
    gap: ROW_GAP,
    overscan: 8,
  })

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
      <div className="flex min-h-0 flex-1 flex-col">
        <SectionHeader addLabel="New agent" title="Agents" onAdd={onNewAgent} />
        <div
          ref={scroller}
          className="min-h-0 shrink-[1000] overflow-y-auto px-1.5"
          style={{ minHeight: `min(${AGENTS_SHARE}, ${String(rows.length === 0 ? EMPTY_HEIGHT : virtualizer.getTotalSize())}px)` }}
        >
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
                      className="flex h-full items-end gap-1.5 px-2 pb-1 text-[12px] text-muted-foreground"
                      data-section={row.section}
                    >
                      <span>{row.title}</span>
                      <span className="text-muted-foreground/70 tabular-nums">{row.count}</span>
                    </div>
                  ) : (
                    <ContextMenu>
                      <ContextMenuTrigger className="h-full">
                        <SessionRow
                          collapsed={row.collapsed}
                          editor={
                            renaming === row.entry.key ? (
                              <RenameField
                                ref={renameInput}
                                entry={row.entry}
                                onDone={() => {
                                  setRenaming(null)
                                }}
                              />
                            ) : null
                          }
                          entering={entering.has(key)}
                          entry={row.entry}
                          guides={row.guides}
                          hasChildren={row.hasChildren}
                          now={now}
                          selected={selected === row.entry.key}
                          unseen={row.entry.session.lastActivityMs > (seen[row.entry.key] ?? 0)}
                          onPointerDown={(event) => {
                            startRowGesture(event, row.entry)
                          }}
                        />
                      </ContextMenuTrigger>
                      <ContextMenuContent finalFocus={() => renameInput.current ?? true}>
                        <ContextMenuItem
                          onClick={() => {
                            setRenaming(row.entry.key)
                          }}
                        >
                          Rename
                        </ContextMenuItem>
                        {row.depth === 0 ? (
                          <ContextMenuItem
                            onClick={() => {
                              togglePin(row.entry.key)
                            }}
                          >
                            {pinned.has(row.entry.key) ? "Unpin" : "Pin"}
                          </ContextMenuItem>
                        ) : null}
                        {hasDisplay(row.entry.key) ? (
                          <ContextMenuItem
                            onClick={() => {
                              openTab(row.entry.agentKey, { kind: "display", session: row.entry.key })
                            }}
                          >
                            View display
                          </ContextMenuItem>
                        ) : null}
                        <ContextMenuItem
                          variant="destructive"
                          onClick={() => {
                            requestClose(row.entry.key)
                          }}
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
        <BotsSection />
      </div>
      <footer className="flex shrink-0 flex-col border-t px-1.5 py-1.5" style={{ gap: ROW_GAP }}>
        <NavItem icon={<FolderIcon animateOnHover size={14} />} label="Files" view="files" />
        <NavItem icon={<KeyIcon animateOnHover size={14} />} label="Vault" view="vault" />
        {desktops.has("host") ? (
          <NavItem icon={<AirplayIcon animateOnHover size={14} />} label="Desktop" view="desktop" />
        ) : null}
        <NavItem icon={<SettingsIcon animateOnHover size={14} />} label="Settings" view="settings" />
        <ModsMachines places={places} />
      </footer>
    </aside>
  )
}
