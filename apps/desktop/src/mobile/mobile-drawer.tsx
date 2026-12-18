import {
  RiAddLine,
  RiArrowRightSLine,
  RiCloseLine,
  RiFolder3Line,
  RiFolderAddLine,
  RiFolderOpenLine,
  RiGroupLine,
  RiSettings3Line,
  RiSidebarFoldLine,
  RiTerminalBoxLine,
} from "@remixicon/react"
import { AnimatePresence, motion } from "motion/react"
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"

import { BotStatusAvatar } from "@/bots/bot-avatar"
import { NoReadyProvider } from "@/bots/bot-dialog"
import { botMenuActions, collectBotEntries } from "@/bots/bot-row"
import { GroupAvatar } from "@/bots/group-avatar"
import { folderEditorStore, groupEditorStore, useOrganized } from "@/bots/organization"
import {
  DragSurfaceContext,
  FOLDERS,
  organizationErrorStore,
  rowOffsets,
  useArrangedRows,
  useDragged,
  useFolderDropActive,
  type RowMetrics,
} from "@/bots/organization-drag"
import {
  DRAG_SLOT,
  folderMenuActions,
  groupMenuActions,
  MotionRow,
  RowPresence,
  SidebarDragOverlay,
  useEnteringKeys,
  useStartDrag,
  type MenuAction,
} from "@/bots/organization-rows"
import {
  MOBILE_BOTS_ACTIVE_INTERVAL_MS,
  MOBILE_BOTS_IDLE_INTERVAL_MS,
  botActivityStore,
  botEditorStore,
  botKey,
  botSeenStore,
  replyingBots,
  botsStore,
  keepPlaces,
  loadProviders,
  refreshBots,
  groupKey,
  showBot,
  showGroup,
  shownBotStore,
  shownGroupStore,
  usableProviders,
} from "@/bots/store"
import { MangoLogo } from "@/components/brand/mango-logo"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { NewSessionMenu } from "@/dialogs/new-session-menu"
import { age } from "@/lib/age"
import { useNow } from "@/lib/clock"
import type { PlaceSnapshot, Session } from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { isConnected, placeDot, placeText } from "@/lib/place-status"
import { cx } from "@/utils/cx"
import { useDocumentVisible } from "@/lib/visibility"
import { ProgramIcon } from "@/sidebar/programs"
import {
  botRollupIndicator,
  botRollupSection,
  botRowKey,
  folderPlaceLabel,
  groupIndicator,
  sidebarRowKey,
  visibleSessionRowKey,
  type BotEntry,
  type FolderEntry,
  type GroupEntry,
  type SidebarRow,
} from "@/sidebar/rows"
import { indicatorState } from "@/sidebar/session-row"
import { modApi } from "@/mods/api"
import { Machines } from "@/mods/bundled/host-usage/machines"
import { SidebarFooterNav } from "@/sidebar/sidebar-footer"
import { SidebarTabs, sidebarPanelId, sidebarTabId } from "@/sidebar/sidebar-tabs"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { toggleView, viewStore } from "@/state/view"
import { toggleCollapsed, workspaceStore } from "@/state/workspace"

import { useBackLayer } from "./mobile-back"
import { attachMobileDrawerGesture } from "./mobile-drawer-gesture"
import { MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces, remoteSessions } from "./mobile-places"
import { useOptimisticPlaces, useReconnectablePlaces } from "./mobile-reconnect"

const DrawerApps = lazy(() => import("@/apps/mobile-apps-view").then((module) => ({ default: module.DrawerApps })))

const DrawerDesigns = lazy(() => import("@/design/design-sidebar").then((module) => ({ default: module.DesignJourneyList })))

const MOBILE_MODS = modApi({}, () => undefined)

const DRAWER_WIDTH = 312
const DRAWER_SPRING = { type: "spring", stiffness: 420, damping: 38, mass: 0.85 } as const
const IDLE_DRAG = { offset: 0, dragging: false }

function keepOpen() {}
const ROW_START = 10
const INDENT = 16
const ICON = 15
const ROW_HEIGHT = 40
const SECTION_HEIGHT = 34
const METRICS: RowMetrics = {
  heightOf: (row: SidebarRow) => (row.kind === "section" ? SECTION_HEIGHT : ROW_HEIGHT),
  gap: 2,
}
const DRAGGABLE = "touch-pan-y select-none [-webkit-touch-callout:none]"

function lineX(level: number): number {
  return ROW_START + level * INDENT + ICON / 2
}

function DrawerTreeLines({ guides, open }: { guides: readonly boolean[]; open: boolean }) {
  const depth = guides.length
  return (
    <>
      {guides.map((continues, level) => {
        const own = level === depth - 1
        return (
          <Fragment key={level}>
            {own ? (
              <span
                className="pointer-events-none absolute top-0 h-1/2 rounded-bl-md border-b border-l border-separator-border"
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 3 }}
              />
            ) : null}
            {continues ? (
              <span
                className={cx("pointer-events-none absolute bottom-0 border-l border-separator-border", own ? "top-1/2" : "top-0")}
                style={{ left: lineX(level) }}
              />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className="pointer-events-none absolute bottom-0 border-l border-separator-border"
          style={{ left: lineX(depth), top: `calc(50% + ${String(ICON / 2 + 2)}px)` }}
        />
      ) : null}
    </>
  )
}

function DrawerSessionRow({
  entry,
  guides,
  hasChildren,
  collapsed,
  unseen,
  selected,
  now,
  onSelect,
}: {
  entry: SessionEntry
  guides: readonly boolean[]
  hasChildren: boolean
  collapsed: boolean
  unseen: boolean
  selected: boolean
  now: number
  onSelect: (entry: SessionEntry) => void
}) {
  const depth = guides.length
  return (
    <div
      className={cx(
        "relative flex h-10 items-center gap-2.5 rounded-xl pr-2.5 text-body-regular transition-colors active:bg-background-tertiary-default",
        selected ? "bg-background-tertiary-default text-text-primary" : "text-text-primary hover:bg-background-secondary-hover",
      )}
      data-mobile-session={entry.key}
      role="button"
      style={{ paddingLeft: ROW_START + depth * INDENT }}
      tabIndex={0}
      onClick={() => {
        onSelect(entry)
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onSelect(entry)
        }
      }}
    >
      <DrawerTreeLines guides={guides} open={hasChildren && !collapsed} />
      <span className="flex shrink-0 items-center justify-center text-text-secondary" data-program={entry.session.program ?? ""}>
        <ProgramIcon program={entry.session.program} size={ICON} />
      </span>
      <span className="min-w-0 flex-1 truncate font-normal">{entry.session.name}</span>
      {depth === 0 ? <span className="shrink-0 text-caption-1-regular text-text-tertiary">{entry.placeLabel}</span> : null}
      {hasChildren ? (
        <button
          aria-label={collapsed ? "Expand workers" : "Collapse workers"}
          data-no-drag=""
          className={cx(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-text-tertiary transition-transform duration-150 active:bg-background-tertiary-default",
            !collapsed && "rotate-90",
          )}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            toggleCollapsed(entry.key)
          }}
        >
          <RiArrowRightSLine size={13} />
        </button>
      ) : null}
      <span className="w-7 shrink-0 text-right text-caption-1-regular text-text-tertiary tabular-nums">
        {age(entry.session.lastActivityMs, now)}
      </span>
      <StateIndicator state={indicatorState(entry, unseen)} />
    </div>
  )
}

function DrawerRowMenu({ label, actions, onPicked }: { label: string; actions: readonly MenuAction[]; onPicked: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label} actions`}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-tertiary active:bg-background-tertiary-default"
        data-no-drag=""
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        <RiSettings3Line size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.id}
            variant={action.destructive ? "destructive" : undefined}
            onClick={() => {
              action.run()
              onPicked()
            }}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function DrawerFolderRow({
  entry,
  count,
  collapsed,
  indicator,
  rowKey,
  onClose,
}: {
  entry: FolderEntry
  count: number
  collapsed: boolean
  indicator: ReturnType<typeof groupIndicator>
  rowKey: string
  onClose: () => void
}) {
  const dropActive = useFolderDropActive(rowKey)
  const dragged = useDragged(rowKey)
  const start = useStartDrag({ kind: "folder", rowKey, container: FOLDERS, entry })
  const Icon = collapsed && !dropActive ? RiFolder3Line : RiFolderOpenLine
  const toggle = () => {
    toggleCollapsed(rowKey)
  }
  return (
    <div
      aria-expanded={!collapsed}
      className={cx(
        "relative flex h-10 items-center gap-2.5 rounded-xl pr-1.5 text-body-regular text-text-primary transition-[background-color,box-shadow,scale] duration-200 ease-out hover:bg-background-secondary-hover active:bg-background-tertiary-default motion-reduce:transition-none",
        DRAGGABLE,
        dropActive && "scale-[1.02] bg-background-tertiary-default ring-2 ring-border-focus-ring ring-inset",
        dragged && DRAG_SLOT,
      )}
      data-drop-active={dropActive ? "true" : undefined}
      data-dragging={dragged ? "true" : undefined}
      data-mobile-folder={entry.key}
      role="button"
      style={{ paddingLeft: ROW_START }}
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          toggle()
        }
      }}
      onPointerDown={start}
    >
      <DrawerTreeLines guides={[]} open={count > 0 && !collapsed} />
      <Icon className="shrink-0 text-text-secondary" size={ICON + 3} />
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{count}</span>
      <span className="max-w-20 shrink-0 truncate text-caption-1-regular text-text-tertiary">{folderPlaceLabel(entry)}</span>
      <RiArrowRightSLine aria-hidden className={cx("shrink-0 text-text-tertiary transition-transform duration-200 ease-out", !collapsed && "rotate-90")} size={13} />
      <StateIndicator state={indicator} />
      <DrawerRowMenu actions={folderMenuActions(entry)} label={entry.name} onPicked={onClose} />
    </div>
  )
}

function DrawerGroupRow({
  entry,
  guides,
  selected,
  container,
  onClose,
}: {
  entry: GroupEntry
  guides: readonly boolean[]
  selected: boolean
  container: string
  onClose: () => void
}) {
  const { group } = entry.listed
  const dragged = useDragged(entry.key)
  const start = useStartDrag({ kind: "group", rowKey: entry.key, container, entry })
  const open = () => {
    showGroup(entry.place, group.id)
    onClose()
  }
  return (
    <div
      className={cx(
        "relative flex h-10 items-center gap-2.5 rounded-xl pr-1.5 text-body-regular transition-colors active:bg-background-tertiary-default",
        DRAGGABLE,
        selected ? "bg-background-tertiary-default text-text-primary" : "text-text-primary hover:bg-background-secondary-hover",
        dragged && DRAG_SLOT,
      )}
      data-dragging={dragged ? "true" : undefined}
      data-mobile-group={entry.key}
      role="button"
      style={{ paddingLeft: ROW_START + guides.length * INDENT }}
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          open()
        }
      }}
      onPointerDown={start}
    >
      <DrawerTreeLines guides={guides} open={false} />
      <GroupAvatar avatars={entry.members.map((member) => member.listed.bot.spec.avatar)} size={20} />
      <span className="min-w-0 flex-1 truncate">{group.spec.name}</span>
      <span className="shrink-0 text-caption-1-regular text-text-tertiary">{entry.placeLabel}</span>
      <StateIndicator state={groupIndicator(entry)} />
      <DrawerRowMenu actions={groupMenuActions(entry.place, group)} label={group.spec.name} onPicked={onClose} />
    </div>
  )
}

function DrawerBotRow({
  entry,
  workers,
  selected,
  pinned,
  guides,
  hasWorkers,
  collapsed,
  container,
  onClose,
  onToggleCollapse,
}: {
  entry: BotEntry
  workers: readonly Session[]
  selected: boolean
  pinned: boolean
  container: string
  guides: readonly boolean[]
  hasWorkers: boolean
  collapsed: boolean
  onClose: () => void
  onToggleCollapse: () => void
}) {
  const { place, listed, avatarState } = entry
  const { bot } = listed
  const rollup = botRollupSection(entry, workers)
  const rowKey = botRowKey(entry)
  const dragged = useDragged(rowKey)
  const start = useStartDrag({ kind: "bot", rowKey, container, entry })
  const openBot = () => {
    showBot(place, bot.id)
    onClose()
  }
  return (
    <div
      className={cx(
        "relative flex h-10 items-center gap-2.5 rounded-xl pr-1.5 text-body-regular transition-colors active:bg-background-tertiary-default",
        DRAGGABLE,
        selected ? "bg-background-tertiary-default text-text-primary" : "text-text-primary hover:bg-background-secondary-hover",
        dragged && DRAG_SLOT,
      )}
      data-bot-state={rollup}
      data-dragging={dragged ? "true" : undefined}
      data-mobile-bot={entry.key}
      role="button"
      style={{ paddingLeft: ROW_START + guides.length * INDENT }}
      tabIndex={0}
      onClick={openBot}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          openBot()
        }
      }}
      onPointerDown={start}
    >
      <DrawerTreeLines guides={guides} open={hasWorkers && !collapsed} />
      <BotStatusAvatar avatar={bot.spec.avatar} size={20} state={avatarState} stillWhenIdle />
      <span className="min-w-0 flex-1 truncate">{bot.spec.name}</span>
      <span className="shrink-0 text-caption-1-regular text-text-tertiary">{entry.placeLabel}</span>
      {hasWorkers ? (
        <button
          aria-label={collapsed ? "Expand workers" : "Collapse workers"}
          data-no-drag=""
          className={cx(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-text-tertiary transition-transform duration-150 active:bg-background-tertiary-default",
            !collapsed && "rotate-90",
          )}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onToggleCollapse()
          }}
        >
          <RiArrowRightSLine size={13} />
        </button>
      ) : null}
      <StateIndicator state={botRollupIndicator(entry, workers)} />
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`${bot.spec.name} actions`}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-tertiary active:bg-background-tertiary-default"
          data-no-drag=""
          onClick={(event) => {
            event.stopPropagation()
          }}
        >
          <RiSettings3Line size={14} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {botMenuActions(place, bot, pinned, listed.folder ?? null).map((action) => (
            <DropdownMenuItem
              key={action.id}
              variant={action.destructive ? "destructive" : undefined}
              onClick={() => {
                action.run()
                if (action.id === "worker" || action.id === "edit" || action.id === "move") onClose()
              }}
            >
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function useRemoteBotsRefresh(remotes: readonly PlaceSnapshot[], hostConfigured: boolean, fast: boolean) {
  const visible = useDocumentVisible()
  const remoteKey = remotes.map((snapshot) => snapshot.place).join(",")
  const connectedKey = remotes
    .filter(isConnected)
    .map((snapshot) => snapshot.place)
    .join(",")
  useEffect(() => {
    const ids = remoteKey === "" ? [] : remoteKey.split(",")
    const connected = connectedKey === "" ? [] : connectedKey.split(",")
    if (!hostConfigured) {
      keepPlaces([])
      const shown = shownBotStore.get()
      if (shown !== null && ids.includes(shown.place)) shownBotStore.set(null)
      return
    }
    keepPlaces(ids)
    if (connected.length === 0 || !visible) return
    const refresh = () => {
      for (const place of connected) void refreshBots(place)
    }
    refresh()
    const interval = fast ? MOBILE_BOTS_ACTIVE_INTERVAL_MS : MOBILE_BOTS_IDLE_INTERVAL_MS
    const timer = setInterval(refresh, interval)
    window.addEventListener("focus", refresh)
    window.addEventListener("online", refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", refresh)
      window.removeEventListener("online", refresh)
    }
  }, [remoteKey, connectedKey, hostConfigured, visible, fast])
}

function MobileDrawerContent({
  activeSessionKey,
  hostConfigured = true,
  places: placesProp,
  sessions: sessionsProp,
  rail = false,
  onClose,
  onSelectSession,
}: {
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  places?: readonly PlaceSnapshot[]
  sessions?: ReadonlyMap<SessionKey, SessionEntry>
  rail?: boolean
  onClose: () => void
  onSelectSession: (entry: SessionEntry) => void
}) {
  const storePlaces = placesStore.use((state) => state.places)
  const storeSessions = placesStore.use((state) => state.sessions)
  const places = placesProp ?? storePlaces
  const remotes = useOptimisticPlaces(useMemo(() => remotePlaces(places), [places]))
  const pinnedList = workspaceStore.use((state) => state.pinned)
  const pinnedBots = workspaceStore.use((state) => state.pinnedBots)
  const collapsedList = workspaceStore.use((state) => state.collapsed)
  const seen = workspaceStore.use((state) => state.seen)
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const view = viewStore.use((current) => current)
  const shownBot = shownBotStore.use((current) => current)
  const shownGroup = shownGroupStore.use((current) => current)
  const botsByPlace = botsStore.use((current) => current)
  const activityMap = botActivityStore.use((current) => current)
  const seenBots = botSeenStore.use((current) => current)
  const now = useNow()

  const online = useNetworkOnline()
  const connected = useMemo(() => remotes.filter(isConnected), [remotes])
  const anyOnline = online && connected.length > 0
  const primary = remotes[0]
  const offlineMessage = hostConfigured ? offlineBannerMessage(online, remotes) : null
  const reconnect = useReconnectablePlaces(online, remotes)
  const filteredSessions = useMemo(
    () => sessionsProp ?? remoteSessions(storeSessions),
    [sessionsProp, storeSessions],
  )
  const botEntries = useMemo(
    () =>
      collectBotEntries(
        remotes,
        botsByPlace,
        activityMap,
        seenBots,
        shownBot,
        view === "bots",
        true,
      ),
    [remotes, botsByPlace, activityMap, seenBots, shownBot, view],
  )
  const organized = useOrganized(botEntries, remotes, true)
  const sessionList = useMemo(() => [...filteredSessions.values()], [filteredSessions])
  const { rows, baseRows, previewRows } = useArrangedRows({ sessions: sessionList, pinned, collapsed, bots: botEntries, pinnedBots, organized })
  const rowKeys = useMemo(() => new Set(rows.map(sidebarRowKey)), [rows])
  const entering = useEnteringKeys(rowKeys)
  const moveError = organizationErrorStore.use((current) => current)
  const offsets = rowOffsets(rows, METRICS)
  const listHeight = rows.length === 0 ? 0 : (offsets.at(-1) ?? 0) + METRICS.heightOf(rows[rows.length - 1] as SidebarRow)
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const surface = useCallback(
    () => (scroller.current === null || list.current === null ? null : { scroller: scroller.current, content: list.current, metrics: METRICS, baseRows, previewRows }),
    [baseRows, previewRows],
  )
  const selectedRow = useMemo(() => {
    if (view === "bots" && shownGroup !== null) return groupKey(shownGroup.place, shownGroup.group)
    if (view === "bots" && shownBot !== null) {
      return botRowKey(botKey(shownBot.place, shownBot.bot))
    }
    if (activeSessionKey === null) return null
    return visibleSessionRowKey(rows, filteredSessions.values(), activeSessionKey, botEntries)
  }, [view, shownBot, shownGroup, activeSessionKey, rows, filteredSessions, botEntries])
  const connectedKey = connected.map((snapshot) => snapshot.place).join(",")
  const providersKey = connected
    .map((snapshot) => {
      const loaded = botsByPlace.get(snapshot.place)
      return `${snapshot.place}:${String(loaded?.bots.length ?? 0)}:${loaded?.providers == null ? "none" : "loaded"}`
    })
    .join("|")

  useEffect(() => {
    for (const place of connectedKey === "" ? [] : connectedKey.split(",")) {
      const loaded = botsStore.get().get(place)
      if ((loaded?.bots.length ?? 0) === 0 && loaded?.providers == null) void loadProviders(place)
    }
  }, [connectedKey, providersKey])

  const noReadyProvider =
    connected.length > 0 &&
    connected.every((snapshot) => {
      const providers = botsByPlace.get(snapshot.place)?.providers
      return providers != null && usableProviders(providers).length === 0
    })

  const panelRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const [dragState, setDragState] = useState(IDLE_DRAG)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  const afterPick = rail ? keepOpen : onClose

  useEffect(() => {
    const panel = panelRef.current
    if (!panel || rail) return
    return attachMobileDrawerGesture(panel, {
      getWidth: () => panel.getBoundingClientRect().width || DRAWER_WIDTH,
      onOffsetChange: (offset, dragging) => {
        setDragState({ offset, dragging })
      },
      onClose: () => {
        onCloseRef.current()
      },
    })
  }, [rail])

  const content = (
    <DragSurfaceContext value={surface}>
      <SidebarDragOverlay />
      <div className="flex min-h-13 shrink-0 items-center justify-between gap-2 px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <MangoLogo className="size-6 shrink-0" />
          <span className="text-title-3-semibold text-text-primary">Mango</span>
          {remotes.map((snapshot) => (
            <span
              key={snapshot.place}
              className="flex items-center gap-1.5 rounded-full border border-separator-border bg-background-tertiary-default px-2 py-0.5 text-caption-2-regular text-text-secondary"
              data-mobile-place={snapshot.place}
            >
              <span className={cx("size-1.5 rounded-full", placeDot(snapshot))} />
              {snapshot.label}
            </span>
          ))}
        </div>
        <button
          aria-label={rail ? "Collapse sidebar" : "Close drawer"}
          className="flex size-8 items-center justify-center rounded-lg text-text-secondary transition-colors active:bg-background-tertiary-default active:text-text-primary"
          data-mobile-drawer-close=""
          type="button"
          onClick={onClose}
        >
          {rail ? <RiSidebarFoldLine size={16} /> : <RiCloseLine size={16} />}
        </button>
      </div>

      <div className="shrink-0 px-2 pb-2">
        <SidebarTabs />
      </div>

      <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />

      {view === "apps" ? (
        <div aria-labelledby={sidebarTabId("apps")} className="flex min-h-0 flex-1 flex-col pt-1" id={sidebarPanelId("apps")} role="tabpanel">
          <Suspense fallback={null}>
            <DrawerApps places={remotes} onClose={afterPick} />
          </Suspense>
        </div>
      ) : view === "design" ? (
        <div aria-labelledby={sidebarTabId("design")} className="flex min-h-0 flex-1 flex-col pt-1" id={sidebarPanelId("design")} role="tabpanel">
          <Suspense fallback={null}>
            <DrawerDesigns mobile onOpen={afterPick} />
          </Suspense>
        </div>
      ) : (
        <div
          aria-labelledby={sidebarTabId("agents")}
          ref={scroller}
          className="mobile-scroll min-h-0 flex-1 touch-pan-y overflow-y-auto px-2 pb-3"
          id={sidebarPanelId("agents")}
          role="tabpanel"
        >
          <div className="flex h-10 items-center justify-between px-2">
            <span className="text-body-medium text-text-primary">Agents</span>
            <div className="flex items-center gap-0.5">
              <NewSessionMenu
                disabled={!anyOnline}
                trigger={
                  <button
                    aria-label="New session"
                    className="flex size-8 items-center justify-center rounded-lg text-text-secondary transition-colors active:bg-background-tertiary-default active:text-text-primary disabled:opacity-35"
                    data-mobile-new-session
                    type="button"
                  />
                }
                triggerContent={<RiTerminalBoxLine size={15} />}
                onSelect={afterPick}
              />
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label="New group or folder"
                  className="flex size-8 items-center justify-center rounded-lg text-text-secondary transition-colors active:bg-background-tertiary-default active:text-text-primary disabled:opacity-35"
                  data-mobile-new-organization=""
                  disabled={!anyOnline}
                >
                  <RiFolderAddLine size={16} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem
                    data-mobile-new-group=""
                    onClick={() => {
                      groupEditorStore.set({ place: connected.length === 1 ? (connected[0]?.place ?? null) : null, group: null })
                      afterPick()
                    }}
                  >
                    <RiGroupLine className="text-foreground-icon-secondary" size={16} />
                    New group
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-mobile-new-folder=""
                    onClick={() => {
                      folderEditorStore.set({ place: connected.length === 1 ? (connected[0]?.place ?? null) : null, folder: null })
                      afterPick()
                    }}
                  >
                    <RiFolderAddLine className="text-foreground-icon-secondary" size={16} />
                    New folder
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                aria-label="New persistent agent"
                className="flex size-8 items-center justify-center rounded-lg text-text-secondary transition-colors active:bg-background-tertiary-default active:text-text-primary disabled:opacity-35"
                data-mobile-new-bot
                disabled={!anyOnline}
                type="button"
                onClick={() => {
                  botEditorStore.set({
                    place: connected.length === 1 ? (connected[0]?.place ?? null) : null,
                    bot: null,
                  })
                  afterPick()
                }}
              >
                <RiAddLine size={16} />
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-0.5" data-section="mobile-agents">
            {rows.length === 0 ? (
              <p className="px-2.5 py-2 text-body-2-regular text-text-tertiary">
                {remotes.length === 0
                  ? "Configure a machine to see agents."
                  : anyOnline
                    ? "No active agents."
                    : primary
                      ? `${primary.label} is ${placeText(primary)}.`
                      : "No machines configured."}
              </p>
            ) : (
              <div ref={list} className="relative" style={{ height: listHeight }}>
                <RowPresence keys={rowKeys}>
                  {rows.map((row, index) => {
                    const key = sidebarRowKey(row)
                    return (
                      <MotionRow key={key} height={METRICS.heightOf(row)} rowKey={key} y={offsets[index] ?? 0}>
                        <div className={cx("h-full", entering.has(key) && "animate-row-enter")}>
                          {row.kind === "section" ? (
                            <div className="flex h-full items-end gap-2 px-2.5 pb-1 text-body-2-regular text-text-tertiary">
                              <span>{row.title}</span>
                              <span className="tabular-nums text-text-tertiary">{row.count}</span>
                            </div>
                          ) : row.kind === "folder" ? (
                            <DrawerFolderRow
                              collapsed={row.collapsed}
                              count={row.count}
                              entry={row.entry}
                              indicator={row.indicator}
                              rowKey={row.rowKey}
                              onClose={afterPick}
                            />
                          ) : row.kind === "group" ? (
                            <DrawerGroupRow container={row.container} entry={row.entry} guides={row.guides} selected={selectedRow === row.rowKey} onClose={afterPick} />
                          ) : row.kind === "bot" ? (
                            <DrawerBotRow
                              collapsed={row.collapsed}
                              container={row.container}
                              entry={row.entry}
                              guides={row.guides}
                              hasWorkers={row.hasChildren}
                              pinned={pinnedBots.includes(row.entry.key)}
                              selected={selectedRow === row.rowKey}
                              workers={row.workerKeys.flatMap((workerKey) => {
                                const worker = filteredSessions.get(workerKey)
                                return worker ? [worker.session] : []
                              })}
                              onClose={afterPick}
                              onToggleCollapse={() => {
                                toggleCollapsed(row.rowKey)
                              }}
                            />
                          ) : (
                            <DrawerSessionRow
                              collapsed={row.collapsed}
                              entry={row.entry}
                              guides={row.guides}
                              hasChildren={row.hasChildren}
                              now={now}
                              selected={selectedRow === row.entry.key}
                              unseen={row.entry.session.lastActivityMs > (seen[row.entry.key] ?? 0)}
                              onSelect={(entry) => {
                                onSelectSession(entry)
                                afterPick()
                              }}
                            />
                          )}
                        </div>
                      </MotionRow>
                    )
                  })}
                </RowPresence>
              </div>
            )}
            {moveError === null ? null : (
              <p className="px-2.5 py-1 text-caption-1-regular break-words text-text-destructive" role="alert">
                {moveError}
              </p>
            )}
            {noReadyProvider && botEntries.length === 0 && rows.length === 0 ? (
              <NoReadyProvider className="px-2.5 py-1.5" />
            ) : null}
            {remotes.flatMap((snapshot) => {
              const error = botsByPlace.get(snapshot.place)?.error
              return error == null
                ? []
                : [
                    <p key={snapshot.place} className="px-2.5 py-1 text-caption-1-regular break-words text-text-destructive" role="alert">
                      {snapshot.label}: {error}
                    </p>,
                  ]
            })}
          </div>
        </div>
      )}

      <nav aria-label="Primary sections" className="shrink-0 border-t border-separator-border px-2 pt-2 pb-1">
        <SidebarFooterNav
          machines={<Machines mango={MOBILE_MODS} places={remotes} />}
          places={remotes}
          touch
          onSelect={(id) => {
            if (id === "vault") toggleView(id)
            else viewStore.set(id)
            afterPick()
          }}
        />
      </nav>
    </DragSurfaceContext>
  )

  if (rail) {
    return (
      <aside
        className="mobile-safe-top mobile-safe-bottom flex h-full w-[288px] shrink-0 flex-col border-r border-separator-border bg-background-secondary-default text-text-primary"
        data-mobile-sidebar-rail=""
      >
        {content}
      </aside>
    )
  }

  return (
    <div className="absolute inset-0 z-40 flex" data-slot="mobile-drawer">
          <motion.button
            key="drawer-backdrop"
            animate={{ opacity: 1 }}
            aria-label="Close navigation drawer"
            className="absolute inset-0 bg-black/70 backdrop-blur-[2px]"
            data-mobile-drawer-backdrop
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            type="button"
            onClick={onClose}
          />

          <motion.aside
            ref={panelRef}
            key="drawer-panel"
            animate={{ x: dragState.offset }}
            className="mobile-safe-top mobile-safe-bottom relative z-10 flex h-full w-[min(84vw,312px)] flex-col border-r border-separator-border bg-background-secondary-default text-text-primary shadow-sidebar"
            data-mobile-drawer-panel
            exit={{ x: -DRAWER_WIDTH, transition: DRAWER_SPRING }}
            initial={{ x: -DRAWER_WIDTH }}
            transition={dragState.dragging ? { duration: 0 } : DRAWER_SPRING}
          >
            {content}
          </motion.aside>
        </div>
  )
}

export function MobileDrawer({
  open,
  rail = false,
  activeSessionKey,
  hostConfigured = true,
  places,
  sessions,
  onClose,
  onSelectSession,
}: {
  open: boolean
  rail?: boolean
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  places?: readonly PlaceSnapshot[]
  sessions?: ReadonlyMap<SessionKey, SessionEntry>
  onClose: () => void
  onSelectSession: (entry: SessionEntry) => void
}) {
  const storePlaces = placesStore.use((state) => state.places)
  const remotes = useMemo(() => places ?? remotePlaces(storePlaces), [places, storePlaces])
  const view = viewStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const anyWorking = replyingBots(byPlace).some((target) => remotes.some((snapshot) => snapshot.place === target.place))

  useRemoteBotsRefresh(remotes, hostConfigured, open || view === "bots" || anyWorking)
  useBackLayer(open && !rail, onClose)

  if (rail) {
    return open ? (
      <MobileDrawerContent
        rail
        activeSessionKey={activeSessionKey}
        hostConfigured={hostConfigured}
        places={remotes}
        sessions={sessions}
        onClose={onClose}
        onSelectSession={onSelectSession}
      />
    ) : null
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <MobileDrawerContent
          key="mobile-drawer"
          activeSessionKey={activeSessionKey}
          hostConfigured={hostConfigured}
          places={remotes}
          sessions={sessions}
          onClose={onClose}
          onSelectSession={onSelectSession}
        />
      ) : null}
    </AnimatePresence>
  )
}
