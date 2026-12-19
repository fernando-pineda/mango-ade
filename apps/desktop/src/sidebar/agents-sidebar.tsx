import { RiFolderAddLine, RiGroupLine, RiRobot2Line } from "@remixicon/react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import * as v from "valibot"

import { NoReadyProvider } from "@/bots/bot-dialog"
import { BotRow, useBotEntries, useBotsRefresh } from "@/bots/bot-row"
import { folderEditorStore, groupEditorStore, useOrganized } from "@/bots/organization"
import { DragSurfaceContext, organizationErrorStore, useArrangedRows, type RowMetrics } from "@/bots/organization-drag"
import { FolderRow, GroupRow, MotionRow, RowPresence, SidebarDragOverlay, useEnteringKeys } from "@/bots/organization-rows"
import { botEditorStore, botKey, botsStore, groupKey, loadProviders, shownBotStore, shownGroupStore, usableProviders } from "@/bots/store"
import { MangoLogo } from "@/components/brand/mango-logo"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { DropdownMenuItem } from "@/components/base/dropdown-menu/dropdown-menu"
import { useNow } from "@/lib/clock"
import { isConnected } from "@/lib/place-status"
import { cx } from "@/utils/cx"
import { sidebarHeaderInset } from "@/shell/mac-window-chrome"
import { ModsMachines } from "@/mods/machines"
import { requestClose } from "@/state/close-confirmation"
import { draggedSession } from "@/state/drag"
import { keepAwakeStore, loadKeepAwake, toggleKeepAwake } from "@/state/keep-awake"
import { liveStore, openLiveControl, toggleLive } from "@/live-control/store"
import { hasDisplay, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { toggleView, viewStore } from "@/state/view"
import { openSession, openTab, placeSession, toggleCollapsed, togglePin, workspaceStore } from "@/state/workspace"

import { RenameField } from "./rename-field"
import { botRowKey, SECTION_HEIGHT, selectedRowKey, sidebarRowKey, type SidebarRow } from "./rows"
import { SectionHeader } from "./section-header"
import { SidebarTabs, sidebarPanelId, sidebarTab, sidebarTabId } from "./sidebar-tabs"
import { ROW_GAP, ROW_HEIGHT, SessionRow } from "./session-row"
import { SidebarFooterNav } from "./sidebar-footer"

const AppsPanel = lazy(() => import("@/apps/apps-panel"))

const DesignSidebar = lazy(() => import("@/design/design-sidebar"))

const edgeSchema = v.picklist(["left", "right", "up", "down"])

const DRAG_THRESHOLD_PX = 4

const METRICS: RowMetrics = {
  heightOf: (row: SidebarRow) => (row.kind === "section" ? SECTION_HEIGHT : ROW_HEIGHT),
  gap: ROW_GAP,
}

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

export function AgentsSidebar() {
  const tab = viewStore.use(sidebarTab)
  return (
    <aside className="flex h-full w-[260px] shrink-0 flex-col overflow-hidden rounded-3xl border border-separator-border bg-background-secondary-default shadow-sidebar">
      <div
        className={cx(
          "flex shrink-0 items-center gap-2 pr-3",
          sidebarHeaderInset(),
        )}
        data-brand="mango"
        data-tauri-drag-region
      >
        <MangoLogo className="pointer-events-none h-5 w-auto" />
        <span className="pointer-events-none text-headline-semibold text-text-primary">Mango</span>
      </div>
      <div className="shrink-0 px-[5px] pb-1.5">
        <SidebarTabs />
      </div>
      <div
        aria-labelledby={sidebarTabId(tab)}
        className="flex min-h-0 flex-1 flex-col"
        id={sidebarPanelId(tab)}
        role="tabpanel"
      >
        {tab === "apps" ? (
          <Suspense fallback={null}>
            <AppsPanel />
          </Suspense>
        ) : tab === "design" ? (
          <Suspense fallback={null}>
            <DesignSidebar />
          </Suspense>
        ) : (
          <AgentsPanel />
        )}
      </div>
      <footer className="shrink-0 border-t border-separator-border p-[7px]">
        <SidebarFooter />
      </footer>
    </aside>
  )
}

function SidebarFooter() {
  const places = placesStore.use((state) => state.places)
  const keepAwake = keepAwakeStore.use((state) => state)
  const available = liveStore.use((state) => state.status?.available === true)
  const enabled = liveStore.use((state) => state.enabled)
  const pending = liveStore.use((state) => state.pending)
  const detail = liveStore.use((state) => state.detail)
  const error = liveStore.use((state) => state.error)
  useEffect(() => {
    void loadKeepAwake()
    openLiveControl()
  }, [])
  return (
    <SidebarFooterNav
      keepAwake={keepAwake}
      live={available ? { enabled, pending, detail, error } : undefined}
      machines={<ModsMachines places={places} />}
      places={places}
      onSelect={(view) => {
        toggleView(view)
      }}
      onToggleKeepAwake={() => {
        void toggleKeepAwake()
      }}
      onToggleLive={() => {
        void toggleLive()
      }}
    />
  )
}

function AgentsPanel() {
  const { places, sessions } = placesStore.use((state) => state)
  const pinnedList = workspaceStore.use((workspace) => workspace.pinned)
  const pinnedBots = workspaceStore.use((workspace) => workspace.pinnedBots)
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
  const botEntries = useBotEntries()
  const organized = useOrganized(botEntries)
  const connected = useMemo(() => places.filter(isConnected), [places])
  useBotsRefresh(connected.map((snapshot) => snapshot.place))
  const sessionList = useMemo(() => [...sessions.values()], [sessions])
  const { rows, baseRows, previewRows } = useArrangedRows({ sessions: sessionList, pinned, collapsed, bots: botEntries, pinnedBots, organized })
  const shownBot = shownBotStore.use((current) => current)
  const shownGroup = shownGroupStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  const selectedBotRow = !botsShown
    ? null
    : shownGroup !== null
      ? groupKey(shownGroup.place, shownGroup.group)
      : shownBot !== null
        ? botRowKey(botKey(shownBot.place, shownBot.bot))
        : null
  const selected = useMemo(
    () => selectedRowKey(rows, sessions, focusedAgent, { bots: botEntries, botRow: selectedBotRow }),
    [rows, sessions, focusedAgent, botEntries, selectedBotRow],
  )
  const rowKeys = useMemo(() => new Set(rows.map(sidebarRowKey)), [rows])
  const entering = useEnteringKeys(rowKeys)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const surface = useCallback(
    () => (scroller.current === null || content.current === null ? null : { scroller: scroller.current, content: content.current, metrics: METRICS, baseRows, previewRows }),
    [baseRows, previewRows],
  )
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const row = rows[index]
      return row === undefined ? ROW_HEIGHT : METRICS.heightOf(row)
    },
    gap: ROW_GAP,
    overscan: 8,
  })
  const botsByPlace = botsStore.use((current) => current)
  const errors = connected.flatMap((snapshot) => {
    const error = botsByPlace.get(snapshot.place)?.error
    return error == null ? [] : [`${snapshot.label}: ${error}`]
  })
  const connectedKey = connected.map((snapshot) => snapshot.place).join(",")
  const noBots = botEntries.length === 0
  useEffect(() => {
    if (!noBots) return
    for (const place of connectedKey === "" ? [] : connectedKey.split(",")) {
      if (botsStore.get().get(place)?.providers == null) void loadProviders(place)
    }
  }, [noBots, connectedKey])
  const moveError = organizationErrorStore.use((current) => current)
  const providerLists = connected.map((snapshot) => botsByPlace.get(snapshot.place)?.providers)
  const noReadyProvider =
    providerLists.length > 0 &&
    providerLists.every((providers) => providers != null && usableProviders(providers).length === 0)

  return (
    <DragSurfaceContext value={surface}>
      <div className="flex min-h-0 flex-1 flex-col">
        <SidebarDragOverlay />
        <SectionHeader
          addLabel="New session"
          extra={
            <>
              <DropdownMenuItem
                data-new-bot=""
                onClick={() => {
                  botEditorStore.set({ place: null, bot: null })
                }}
              >
                <RiRobot2Line className="text-foreground-icon-secondary" size={16} />
                New persistent agent
              </DropdownMenuItem>
              <DropdownMenuItem
                data-new-group=""
                onClick={() => {
                  groupEditorStore.set({ place: null, group: null })
                }}
              >
                <RiGroupLine className="text-foreground-icon-secondary" size={16} />
                New group
              </DropdownMenuItem>
              <DropdownMenuItem
                data-new-folder=""
                onClick={() => {
                  folderEditorStore.set({ place: null, folder: null })
                }}
              >
                <RiFolderAddLine className="text-foreground-icon-secondary" size={16} />
                New folder
              </DropdownMenuItem>
            </>
          }
          title="Agents"
        />
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto px-[7px] pb-1"
          data-agents-list=""
        >
          {rows.length === 0 ? (
            noReadyProvider ? (
              <NoReadyProvider className="px-2 py-1.5" />
            ) : (
              <p className="px-2 py-3 text-body-2-regular text-text-secondary">No agents yet.</p>
            )
          ) : null}
          <div ref={content} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            <RowPresence keys={rowKeys}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index]
                if (!row) return null
                const key = sidebarRowKey(row)
                return (
                  <MotionRow key={key} height={item.size} rowKey={key} y={item.start}>
                    {row.kind === "section" ? (
                      <div
                        className="flex h-full items-end gap-1.5 px-2 pb-1 text-caption-1-medium text-text-secondary"
                        data-section={row.section}
                      >
                        <span>{row.title}</span>
                        <span className="text-text-tertiary tabular-nums">{row.count}</span>
                      </div>
                    ) : row.kind === "folder" ? (
                      <FolderRow
                        collapsed={row.collapsed}
                        count={row.count}
                        entering={entering.has(key)}
                        entry={row.entry}
                        indicator={row.indicator}
                        rowKey={row.rowKey}
                        selected={selected === row.rowKey}
                      />
                    ) : row.kind === "group" ? (
                      <GroupRow container={row.container} entering={entering.has(key)} entry={row.entry} guides={row.guides} selected={selected === row.rowKey} />
                    ) : row.kind === "bot" ? (
                      <BotRow
                        collapsed={row.collapsed}
                        container={row.container}
                        entering={entering.has(key)}
                        entry={row.entry}
                        guides={row.guides}
                        hasWorkers={row.hasChildren}
                        pinned={pinnedBots.includes(row.entry.key)}
                        selected={selected === row.rowKey}
                        workers={row.workerKeys.flatMap((workerKey) => {
                          const worker = sessions.get(workerKey)
                          return worker ? [worker.session] : []
                        })}
                        onToggleCollapse={() => {
                          toggleCollapsed(row.rowKey)
                        }}
                      />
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
                            mobileViewing={row.mobileViewing}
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
                                openTab(row.entry.agentKey, { kind: "browser", session: row.entry.key })
                              }}
                            >
                              Open browser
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
                  </MotionRow>
                )
              })}
            </RowPresence>
          </div>
          {moveError === null ? null : (
            <p className="px-2 py-1 text-caption-1-regular break-words text-text-destructive" role="alert">
              {moveError}
            </p>
          )}
          {errors.map((error) => (
            <p key={error} className="px-2 py-1 text-caption-1-regular break-words text-text-destructive" role="alert">
              {error}
            </p>
          ))}
        </div>
      </div>
    </DragSurfaceContext>
  )
}
