import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useMemo, useRef, useState } from "react"
import { ContextMenu, SideNav, Text, type DropdownMenuEntry, type SideNavItem } from "rift-ds"
import * as v from "valibot"

import { NoReadyProvider } from "@/bots/bot-dialog"
import { BotRow, useBotEntries, useBotsRefresh } from "@/bots/bot-row"
import { botEditorStore, botKey, botsStore, loadProviders, shownBotStore, usableProviders } from "@/bots/store"
import { MangoLogo } from "@/components/brand/mango-logo"
import { useNow } from "@/lib/clock"
import { isConnected } from "@/lib/place-status"
import { IS_MAC } from "@/lib/platform"
import { cn } from "@/lib/utils"
import { ModsMachines } from "@/mods/machines"
import { requestClose } from "@/state/close-confirmation"
import { draggedSession } from "@/state/drag"
import { hasDisplay, placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore, type View } from "@/state/view"
import { openSession, openTab, placeSession, toggleCollapsed, togglePin, workspaceStore } from "@/state/workspace"

import { RenameField } from "./rename-field"
import { SectionHeader } from "./section-header"
import { ROW_GAP, ROW_HEIGHT } from "./metrics"
import { botRowKey, SECTION_HEIGHT, selectedRowKey, sidebarRowKey, sidebarRows } from "./rows"
import { SessionRow } from "./session-row"

const edgeSchema = v.picklist(["left", "right", "up", "down"])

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

const NAV: readonly { view: View; label: string; icon: string }[] = [
  { view: "files", label: "Files", icon: "folder" },
  { view: "vault", label: "Vault", icon: "key" },
  { view: "settings", label: "Settings", icon: "settings" },
]

function FooterNav() {
  const current = viewStore.use((view) => view)
  const items: SideNavItem[] = NAV.map((item) => ({ id: item.view, label: item.label, icon: item.icon, href: `#${item.view}` }))
  return (
    <SideNav
      aria-label="Views"
      currentHref={`#${current}`}
      items={items}
      size="compact"
      onKeyDown={(event) => {
        if (event.key === " " && event.target instanceof HTMLAnchorElement) {
          event.preventDefault()
          event.target.click()
        }
      }}
      onNavigate={(item, event) => {
        event.preventDefault()
        const picked = NAV.find((entry) => entry.view === item.id)?.view
        if (picked) viewStore.set(picked === current ? "terminals" : picked)
      }}
    />
  )
}

function sessionMenu(
  row: { entry: SessionEntry; depth: number; hasChildren: boolean },
  pinned: boolean,
  rename: () => void,
): DropdownMenuEntry[] {
  return [
    { label: "Rename", icon: "edit", onClick: rename },
    ...(row.depth === 0
      ? [
          {
            label: pinned ? "Unpin" : "Pin",
            icon: "keep",
            onClick: () => {
              togglePin(row.entry.key)
            },
          },
        ]
      : []),
    ...(hasDisplay(row.entry.key)
      ? [
          {
            label: "Open browser",
            icon: "language",
            onClick: () => {
              openTab(row.entry.agentKey, { kind: "browser", session: row.entry.key })
            },
          },
        ]
      : []),
    { type: "separator" },
    {
      label: row.hasChildren ? "Close with its sessions" : "Close",
      icon: "close",
      destructive: true,
      onClick: () => {
        requestClose(row.entry.key)
      },
    },
  ]
}

export function AgentsSidebar() {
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
  useEffect(() => {
    if (renaming !== null) renameInput.current?.focus()
  }, [renaming])
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const botEntries = useBotEntries()
  const connected = useMemo(() => places.filter(isConnected), [places])
  useBotsRefresh(connected.map((snapshot) => snapshot.place))
  const rows = useMemo(
    () => sidebarRows(sessions.values(), pinned, collapsed, botEntries, pinnedBots),
    [sessions, pinned, collapsed, botEntries, pinnedBots],
  )
  const shownBot = shownBotStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  const selectedBotRow = botsShown && shownBot !== null ? botRowKey(botKey(shownBot.place, shownBot.bot)) : null
  const selected = useMemo(
    () => selectedRowKey(rows, sessions, focusedAgent, { bots: botEntries, botRow: selectedBotRow }),
    [rows, sessions, focusedAgent, botEntries, selectedBotRow],
  )
  const rowKeys = useMemo(() => new Set(rows.map(sidebarRowKey)), [rows])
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
  const providerLists = connected.map((snapshot) => botsByPlace.get(snapshot.place)?.providers)
  const noReadyProvider =
    providerLists.length > 0 &&
    providerLists.every((providers) => providers != null && usableProviders(providers).length === 0)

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
        <SectionHeader
          addLabel="New bot"
          title="Agents"
          onAdd={() => {
            botEditorStore.set({ place: null, bot: null })
          }}
        />
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1"
          data-agents-list=""
        >
          {rows.length === 0 ? (
            noReadyProvider ? (
              <NoReadyProvider className="px-2 py-1.5" />
            ) : (
              <Text className="px-2 py-3" tone="neutral">
                No bots yet.
              </Text>
            )
          ) : null}
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index]
              if (!row) return null
              const key = sidebarRowKey(row)
              return (
                <div
                  key={key}
                  className="absolute inset-x-0 transition-[top] duration-150 ease-out motion-reduce:transition-none"
                  style={{ height: item.size, top: item.start }}
                >
                  {row.kind === "section" ? (
                    <div
                      className="flex h-full items-end gap-1.5 px-2 pb-1"
                      data-section={row.section}
                    >
                      <Text as="span" tier="caption" tone="neutral">
                        {row.title}
                      </Text>
                      <Text numeric as="span" tier="caption" tone="neutral">
                        {row.count}
                      </Text>
                    </div>
                  ) : row.kind === "bot" ? (
                    <BotRow
                      collapsed={row.collapsed}
                      entering={entering.has(key)}
                      entry={row.entry}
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
                    <ContextMenu
                      aria-label="Session actions"
                      className="h-full"
                      items={sessionMenu(row, pinned.has(row.entry.key), () => {
                        setRenaming(row.entry.key)
                      })}
                      size="compact"
                    >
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
                    </ContextMenu>
                  )}
                </div>
              )
            })}
          </div>
          {errors.map((error) => (
            <Text key={error} className="px-2 py-1 break-words" role="alert" tier="caption" tone="error">
              {error}
            </Text>
          ))}
        </div>
      </div>
      <footer className="flex shrink-0 flex-col border-t px-1.5 py-1.5" style={{ gap: ROW_GAP }}>
        <FooterNav />
        <ModsMachines places={places} />
      </footer>
    </aside>
  )
}
