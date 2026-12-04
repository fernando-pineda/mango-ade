import { BottomNav, Chip, Drawer, DropdownMenu, Heading, IconButton, Stack, StatusDot, Text } from "rift-ds"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"

import { useNetworkOnline } from "@/bots/background-sync"
import { BotStatusAvatar } from "@/bots/bot-avatar"
import { NoReadyProvider } from "@/bots/bot-dialog"
import { botMenuActions, botMenuEntries, collectBotEntries } from "@/bots/bot-row"
import { clearPlaceBotQueues } from "@/bots/queue"
import {
  MOBILE_BOTS_ACTIVE_INTERVAL_MS,
  MOBILE_BOTS_IDLE_INTERVAL_MS,
  botActivityStore,
  botAvatarStateStore,
  botEditorStore,
  botKey,
  botSeenStore,
  botsStore,
  keepPlaces,
  loadProviders,
  refreshBots,
  showBot,
  shownBotStore,
  usableProviders,
} from "@/bots/store"
import { MangoLogo } from "@/components/brand/mango-logo"
import { age } from "@/lib/age"
import { useNow } from "@/lib/clock"
import type { PlaceSnapshot, Session } from "@/lib/ipc"
import { isConnected, placeVariant, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { useDocumentVisible } from "@/lib/visibility"
import { ProgramIcon } from "@/sidebar/programs"
import { botRollupIndicator, botRollupSection, botRowKey, sidebarRows, visibleSessionRowKey, type BotEntry } from "@/sidebar/rows"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore, type View } from "@/state/view"
import { toggleCollapsed, workspaceStore } from "@/state/workspace"

import { attachMobileDrawerGesture } from "./mobile-drawer-gesture"
import { MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces, remoteSessions } from "./mobile-places"

const DRAWER_WIDTH = 312
const IDLE_DRAG = { offset: 0, dragging: false }
const ROW_START = 10
const INDENT = 16
const ICON = 15
const LINE = "pointer-events-none absolute border-[var(--color-bg-container-border)]"

function lineX(level: number): number {
  return ROW_START + level * INDENT + ICON / 2
}

function rowClass(selected: boolean): string {
  return cn(
    "relative flex h-10 items-center gap-2.5 rounded-[var(--radius-300)] transition-colors hover:bg-[var(--color-action-passive-bg-hover)] active:bg-[var(--color-action-passive-bg-active)]",
    selected && "bg-[var(--color-action-passive-bg)]",
  )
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
                className={cn(LINE, "top-0 h-1/2 rounded-bl-md border-b border-l")}
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 3 }}
              />
            ) : null}
            {continues ? (
              <span className={cn(LINE, "bottom-0 border-l", own ? "top-1/2" : "top-0")} style={{ left: lineX(level) }} />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className={cn(LINE, "bottom-0 border-l")}
          style={{ left: lineX(depth), top: `calc(50% + ${String(ICON / 2 + 2)}px)` }}
        />
      ) : null}
    </>
  )
}

function CollapseToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  return (
    <IconButton
      aria-expanded={!collapsed}
      icon={collapsed ? "chevron_right" : "expand_more"}
      label={collapsed ? "Expand workers" : "Collapse workers"}
      size="compact"
      tooltip={false}
      variant="tertiary"
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    />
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
      className={cn(rowClass(selected), "pr-2.5")}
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
      <span className="flex shrink-0 items-center justify-center text-[var(--color-icon-secondary)]" data-program={entry.session.program ?? ""}>
        <ProgramIcon program={entry.session.program} size={ICON} />
      </span>
      <Text truncate as="span" className="min-w-0 flex-1">
        {entry.session.name}
      </Text>
      {depth === 0 ? (
        <Text as="span" className="shrink-0" tier="caption" tone="neutral">
          {entry.placeLabel}
        </Text>
      ) : null}
      {hasChildren ? (
        <CollapseToggle
          collapsed={collapsed}
          onToggle={() => {
            toggleCollapsed(entry.key)
          }}
        />
      ) : null}
      <Text numeric as="span" align="end" className="w-7 shrink-0" tier="caption" tone="neutral">
        {age(entry.session.lastActivityMs, now)}
      </Text>
      <StateIndicator state={indicatorState(entry, unseen)} />
    </div>
  )
}

function DrawerBotRow({
  entry,
  workers,
  selected,
  pinned,
  hasWorkers,
  collapsed,
  onClose,
  onToggleCollapse,
}: {
  entry: BotEntry
  workers: readonly Session[]
  selected: boolean
  pinned: boolean
  hasWorkers: boolean
  collapsed: boolean
  onClose: () => void
  onToggleCollapse: () => void
}) {
  const { place, listed, avatarState } = entry
  const { bot } = listed
  const rollup = botRollupSection(entry, workers)
  const openBot = () => {
    showBot(place, bot.id)
    onClose()
  }
  const actions = botMenuActions(place, bot, pinned).map((action) =>
    action.id === "worker"
      ? {
          ...action,
          run: () => {
            action.run()
            onClose()
          },
        }
      : action,
  )
  return (
    <div
      className={cn(rowClass(selected), "pr-1.5")}
      data-bot-state={rollup}
      data-mobile-bot={entry.key}
      role="button"
      style={{ paddingLeft: ROW_START }}
      tabIndex={0}
      onClick={openBot}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          openBot()
        }
      }}
    >
      <DrawerTreeLines guides={[]} open={hasWorkers && !collapsed} />
      <BotStatusAvatar avatar={bot.spec.avatar} size={20} state={avatarState} stillWhenIdle />
      <Text truncate as="span" className="min-w-0 flex-1">
        {bot.spec.name}
      </Text>
      <Text as="span" className="shrink-0" tier="caption" tone="neutral">
        {entry.placeLabel}
      </Text>
      {hasWorkers ? <CollapseToggle collapsed={collapsed} onToggle={onToggleCollapse} /> : null}
      <StateIndicator state={botRollupIndicator(entry, workers)} />
      <DropdownMenu
        align="end"
        items={botMenuEntries(actions)}
        size="compact"
        trigger={<IconButton icon="settings" label={`${bot.spec.name} actions`} size="compact" tooltip={false} variant="tertiary" />}
        onClick={(event) => {
          event.stopPropagation()
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
        }}
      />
    </div>
  )
}

const FOOTER_ITEMS: readonly { key: Extract<View, "files" | "vault" | "settings">; label: string; icon: string }[] = [
  { key: "files", label: "Files", icon: "folder" },
  { key: "vault", label: "Vault", icon: "key" },
  { key: "settings", label: "Settings", icon: "settings" },
]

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
      for (const place of ids) clearPlaceBotQueues(place)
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
  open,
  activeSessionKey,
  hostConfigured = true,
  places: placesProp,
  sessions: sessionsProp,
  onClose,
  onExited,
  onSelectSession,
  onNewAgent,
}: {
  open: boolean
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  places?: readonly PlaceSnapshot[]
  sessions?: ReadonlyMap<SessionKey, SessionEntry>
  onClose: () => void
  onExited: () => void
  onSelectSession: (entry: SessionEntry) => void
  onNewAgent: () => void
}) {
  const storePlaces = placesStore.use((state) => state.places)
  const storeSessions = placesStore.use((state) => state.sessions)
  const places = placesProp ?? storePlaces
  const remotes = useMemo(() => remotePlaces(places), [places])
  const pinnedList = workspaceStore.use((state) => state.pinned)
  const pinnedBots = workspaceStore.use((state) => state.pinnedBots)
  const collapsedList = workspaceStore.use((state) => state.collapsed)
  const seen = workspaceStore.use((state) => state.seen)
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const view = viewStore.use((current) => current)
  const shownBot = shownBotStore.use((current) => current)
  const botsByPlace = botsStore.use((current) => current)
  const liveMap = botAvatarStateStore.use((current) => current)
  const activityMap = botActivityStore.use((current) => current)
  const seenBots = botSeenStore.use((current) => current)
  const now = useNow()

  const online = useNetworkOnline()
  const connected = useMemo(() => remotes.filter(isConnected), [remotes])
  const anyOnline = online && connected.length > 0
  const primary = remotes[0]
  const offlineMessage = hostConfigured ? offlineBannerMessage(online, remotes) : null
  const filteredSessions = useMemo(
    () => sessionsProp ?? remoteSessions(storeSessions),
    [sessionsProp, storeSessions],
  )
  const botEntries = useMemo(
    () =>
      collectBotEntries(
        remotes,
        botsByPlace,
        liveMap,
        activityMap,
        seenBots,
        shownBot,
        view === "bots",
        true,
      ),
    [remotes, botsByPlace, liveMap, activityMap, seenBots, shownBot, view],
  )
  const rows = useMemo(
    () => sidebarRows(filteredSessions.values(), pinned, collapsed, botEntries, pinnedBots),
    [filteredSessions, pinned, collapsed, botEntries, pinnedBots],
  )
  const selectedRow = useMemo(() => {
    if (view === "bots" && shownBot !== null) {
      return botRowKey(botKey(shownBot.place, shownBot.bot))
    }
    if (activeSessionKey === null) return null
    return visibleSessionRowKey(rows, filteredSessions.values(), activeSessionKey, botEntries)
  }, [view, shownBot, activeSessionKey, rows, filteredSessions, botEntries])
  const connectedKey = connected.map((snapshot) => snapshot.place).join(",")
  const providersKey = connected
    .map((snapshot) => {
      const loaded = botsByPlace.get(snapshot.place)
      return `${snapshot.place}:${String(loaded?.bots.length ?? 0)}:${loaded?.providers == null ? "none" : "loaded"}`
    })
    .join("|")

  useEffect(() => {
    if (!open) return
    for (const place of connectedKey === "" ? [] : connectedKey.split(",")) {
      const loaded = botsStore.get().get(place)
      if ((loaded?.bots.length ?? 0) === 0 && loaded?.providers == null) void loadProviders(place)
    }
  }, [open, connectedKey, providersKey])

  const noReadyProvider =
    connected.length > 0 &&
    connected.every((snapshot) => {
      const providers = botsByPlace.get(snapshot.place)?.providers
      return providers != null && usableProviders(providers).length === 0
    })

  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const onCloseRef = useRef(onClose)
  const [dragState, setDragState] = useState(IDLE_DRAG)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open && panel && getComputedStyle(panel).transitionDuration === "0s") onExited()
  }, [open, panel, onExited])

  useEffect(() => {
    if (!panel) return
    return attachMobileDrawerGesture(panel, {
      getWidth: () => panel.getBoundingClientRect().width || DRAWER_WIDTH,
      onOffsetChange: (offset, dragging) => {
        setDragState({ offset, dragging })
      },
      onClose: () => {
        onCloseRef.current()
      },
    })
  }, [panel])

  return (
    <Drawer
      ref={setPanel}
      closeLabel="Close drawer"
      data-mobile-drawer-panel=""
      data-slot="mobile-drawer"
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget) onExited()
      }}
      footer={
        <BottomNav
          activeKey={view}
          aria-label="Primary sections"
          className="w-full"
          items={[...FOOTER_ITEMS]}
          onValueChange={(key) => {
            const picked = FOOTER_ITEMS.find((item) => item.key === key)
            if (!picked) return
            viewStore.set(picked.key)
            onClose()
          }}
        />
      }
      heading={
        <Stack wrap align="center" direction="row" gap="200">
          <MangoLogo className="size-6 shrink-0 text-[var(--color-text-heading)]" />
          <Heading level={2} tier="heading-3">
            Mango
          </Heading>
          {remotes.map((snapshot) => (
            <Chip
              key={snapshot.place}
              data-mobile-place={snapshot.place}
              icon={<StatusDot decorative size="xs" variant={placeVariant(snapshot)} />}
              label={snapshot.label}
              size="compact"
            />
          ))}
        </Stack>
      }
      open={open}
      side="left"
      style={{
        width: `min(84vw, ${String(DRAWER_WIDTH)}px)`,
        paddingTop: "calc(var(--padding-500) + env(safe-area-inset-top, 0px))",
        paddingBottom: "max(env(safe-area-inset-bottom, 0px), var(--padding-300))",
        ...(dragState.dragging ? { transform: `translateX(${String(dragState.offset)}px)`, transition: "none" } : {}),
      }}
      title="Navigation"
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <Stack className="mobile-scroll min-h-full touch-pan-y" gap="200">
        <MobileOfflineBanner message={offlineMessage} />
        <div className="flex h-10 items-center justify-between">
          <Heading level={3} tier="title-body">
            Agents
          </Heading>
          <Stack align="center" direction="row" gap="050">
            <IconButton
              data-mobile-new-agent=""
              disabled={!anyOnline}
              icon="terminal"
              label="New agent"
              variant="tertiary"
              onClick={() => {
                onClose()
                onNewAgent()
              }}
            />
            <IconButton
              data-mobile-new-bot=""
              disabled={!anyOnline}
              icon="add"
              label="New bot"
              variant="tertiary"
              onClick={() => {
                botEditorStore.set({
                  place: connected.length === 1 ? (connected[0]?.place ?? null) : null,
                  bot: null,
                })
                onClose()
              }}
            />
          </Stack>
        </div>

        <div className="flex flex-col gap-0.5" data-section="mobile-agents">
          {rows.length === 0 ? (
            <Text className="px-2.5 py-2" tone="neutral">
              {remotes.length === 0
                ? "Configure a machine to see agents."
                : anyOnline
                  ? "No active agents."
                  : primary
                    ? `${primary.label} is ${placeText(primary)}.`
                    : "No machines configured."}
            </Text>
          ) : (
            rows.map((row) =>
              row.kind === "section" ? (
                <div key={`section:${row.section}`} className="mt-2.5 mb-1 flex items-center gap-2 px-2.5 first:mt-0.5">
                  <Text as="span" tier="caption" tone="neutral">
                    {row.title}
                  </Text>
                  <Text numeric as="span" tier="caption" tone="neutral">
                    {row.count}
                  </Text>
                </div>
              ) : row.kind === "bot" ? (
                <DrawerBotRow
                  key={row.rowKey}
                  collapsed={row.collapsed}
                  entry={row.entry}
                  hasWorkers={row.hasChildren}
                  pinned={pinnedBots.includes(row.entry.key)}
                  selected={selectedRow === row.rowKey}
                  workers={row.workerKeys.flatMap((workerKey) => {
                    const worker = filteredSessions.get(workerKey)
                    return worker ? [worker.session] : []
                  })}
                  onClose={onClose}
                  onToggleCollapse={() => {
                    toggleCollapsed(row.rowKey)
                  }}
                />
              ) : (
                <DrawerSessionRow
                  key={row.entry.key}
                  collapsed={row.collapsed}
                  entry={row.entry}
                  guides={row.guides}
                  hasChildren={row.hasChildren}
                  now={now}
                  selected={selectedRow === row.entry.key}
                  unseen={row.entry.session.lastActivityMs > (seen[row.entry.key] ?? 0)}
                  onSelect={(entry) => {
                    onSelectSession(entry)
                    onClose()
                  }}
                />
              ),
            )
          )}
          {noReadyProvider && botEntries.length === 0 && rows.length === 0 ? (
            <NoReadyProvider className="px-2.5 py-1.5" />
          ) : null}
          {remotes.flatMap((snapshot) => {
            const error = botsByPlace.get(snapshot.place)?.error
            return error == null
              ? []
              : [
                  <Text key={snapshot.place} className="px-2.5 py-1 break-words" role="alert" tier="caption" tone="error">
                    {snapshot.label}: {error}
                  </Text>,
                ]
          })}
        </div>
      </Stack>
    </Drawer>
  )
}
export function MobileDrawer({
  open,
  activeSessionKey,
  hostConfigured = true,
  places,
  sessions,
  onClose,
  onSelectSession,
  onNewAgent,
}: {
  open: boolean
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  places?: readonly PlaceSnapshot[]
  sessions?: ReadonlyMap<SessionKey, SessionEntry>
  onClose: () => void
  onSelectSession: (entry: SessionEntry) => void
  onNewAgent: () => void
}) {
  const storePlaces = placesStore.use((state) => state.places)
  const remotes = useMemo(() => places ?? remotePlaces(storePlaces), [places, storePlaces])
  const view = viewStore.use((current) => current)
  const anyReplying = botsStore.use((current) =>
    remotes.some((snapshot) => current.get(snapshot.place)?.bots.some((entry) => entry.replying) ?? false),
  )

  const [present, setPresent] = useState(open)
  const onExited = useCallback(() => {
    setPresent(false)
  }, [])

  useRemoteBotsRefresh(remotes, hostConfigured, open || view === "bots" || anyReplying)

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      setPresent(true)
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [open])

  if (!open && !present) return null

  return (
    <MobileDrawerContent
      activeSessionKey={activeSessionKey}
      hostConfigured={hostConfigured}
      open={open && present}
      places={remotes}
      sessions={sessions}
      onClose={onClose}
      onExited={onExited}
      onNewAgent={onNewAgent}
      onSelectSession={onSelectSession}
    />
  )
}