import { AnimatePresence, motion } from "motion/react"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"

import { useNetworkOnline } from "@/bots/background-sync"
import { avatarToIndicatorState, BotStatusAvatar } from "@/bots/bot-avatar"
import { NoReadyProvider } from "@/bots/bot-dialog"
import type { ListedBot } from "@/bots/ipc"
import { clearPlaceBotQueues } from "@/bots/queue"
import {
  MOBILE_BOTS_ACTIVE_INTERVAL_MS,
  MOBILE_BOTS_IDLE_INTERVAL_MS,
  botAvatarStateStore,
  botEditorStore,
  botsStore,
  keepPlaces,
  loadProviders,
  refreshBots,
  resolveBotAvatarState,
  showBot,
  shownBotStore,
  usableProviders,
} from "@/bots/store"
import { ChevronRightIcon } from "@/components/animate-ui/icons/chevron-right"
import { FolderIcon } from "@/components/animate-ui/icons/folder"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { SettingsIcon } from "@/components/animate-ui/icons/settings"
import { XIcon } from "@/components/animate-ui/icons/x"
import { MangoLogo } from "@/components/brand/mango-logo"
import { age } from "@/lib/age"
import { useNow } from "@/lib/clock"
import { isConnected, placeDot, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import type { Icon } from "@/mods/api"
import { useDocumentVisible } from "@/lib/visibility"
import { ProgramIcon } from "@/sidebar/programs"
import { sidebarRows } from "@/sidebar/rows"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore, type View } from "@/state/view"
import { toggleCollapsed, workspaceStore } from "@/state/workspace"

import { attachMobileDrawerGesture } from "./mobile-drawer-gesture"
import { MobileOfflineBanner } from "./mobile-header"
import { hostPlace, hostSessions, offlineBannerMessage } from "./mobile-places"

const DRAWER_WIDTH = 312
const DRAWER_SPRING = { type: "spring", stiffness: 420, damping: 38, mass: 0.85 } as const
const IDLE_DRAG = { offset: 0, dragging: false }
const ROW_START = 10
const INDENT = 16
const ICON = 15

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
                className="pointer-events-none absolute top-0 h-1/2 rounded-bl-md border-b border-l border-white/[0.13]"
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 3 }}
              />
            ) : null}
            {continues ? (
              <span
                className={cn("pointer-events-none absolute bottom-0 border-l border-white/[0.13]", own ? "top-1/2" : "top-0")}
                style={{ left: lineX(level) }}
              />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className="pointer-events-none absolute bottom-0 border-l border-white/[0.13]"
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
      className={cn(
        "relative flex h-10 items-center gap-2.5 rounded-xl pr-2.5 text-[14px] transition-colors active:bg-white/[0.1]",
        selected ? "bg-white/[0.1] text-white" : "text-white/90 hover:bg-white/[0.05]",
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
      <span className="flex shrink-0 items-center justify-center text-white/60" data-program={entry.session.program ?? ""}>
        <ProgramIcon program={entry.session.program} size={ICON} />
      </span>
      <span className="min-w-0 flex-1 truncate font-normal">{entry.session.name}</span>
      {depth === 0 ? <span className="shrink-0 text-[12px] text-white/45">{entry.placeLabel}</span> : null}
      {hasChildren ? (
        <button
          aria-label={collapsed ? "Expand workers" : "Collapse workers"}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-white/45 transition-transform duration-150 active:bg-white/[0.1]",
            !collapsed && "rotate-90",
          )}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            toggleCollapsed(entry.key)
          }}
        >
          <ChevronRightIcon size={13} />
        </button>
      ) : null}
      <span className="w-7 shrink-0 text-right text-[12px] text-white/45 tabular-nums">
        {age(entry.session.lastActivityMs, now)}
      </span>
      <StateIndicator state={indicatorState(entry, unseen)} />
    </div>
  )
}

function DrawerBotRow({
  listed,
  placeLabel,
  selected,
  onSelect,
}: {
  listed: ListedBot
  placeLabel: string
  selected: boolean
  onSelect: () => void
}) {
  const { bot } = listed
  const liveMap = botAvatarStateStore.use((current) => current)
  const avatarState = resolveBotAvatarState("host", bot.id, listed.replying, liveMap)
  return (
    <button
      className={cn(
        "flex h-10 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[14px] transition-colors active:bg-white/[0.1]",
        selected ? "bg-white/[0.1] text-white" : "text-white/90 hover:bg-white/[0.05]",
      )}
      data-bot-state={avatarState}
      data-mobile-bot={`host:${String(bot.id)}`}
      type="button"
      onClick={onSelect}
    >
      <BotStatusAvatar avatar={bot.spec.avatar} size={20} state={avatarState} stillWhenIdle />
      <span className="min-w-0 flex-1 truncate">{bot.spec.name}</span>
      <span className="shrink-0 text-[12px] text-white/45">{placeLabel}</span>
      <StateIndicator state={avatarToIndicatorState(avatarState)} />
    </button>
  )
}

const FOOTER_ITEMS: readonly { id: Extract<View, "files" | "vault" | "settings">; label: string; icon: Icon }[] = [
  { id: "files", label: "Files", icon: FolderIcon },
  { id: "vault", label: "Vault", icon: KeyIcon },
  { id: "settings", label: "Settings", icon: SettingsIcon },
]

function useHostBotsRefresh(connected: boolean, hostConfigured: boolean, fast: boolean) {
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!hostConfigured) {
      keepPlaces([])
      clearPlaceBotQueues("host")
      if (shownBotStore.get()?.place === "host") shownBotStore.set(null)
      return
    }
    keepPlaces(["host"])
    if (!connected || !visible) return
    const refresh = () => {
      void refreshBots("host")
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
  }, [connected, hostConfigured, visible, fast])
}

function MobileDrawerContent({
  activeSessionKey,
  hostConfigured = true,
  onClose,
  onSelectSession,
  onNewAgent,
}: {
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  onClose: () => void
  onSelectSession: (entry: SessionEntry) => void
  onNewAgent: () => void
}) {
  const places = placesStore.use((state) => state.places)
  const sessions = placesStore.use((state) => state.sessions)
  const pinnedList = workspaceStore.use((state) => state.pinned)
  const collapsedList = workspaceStore.use((state) => state.collapsed)
  const seen = workspaceStore.use((state) => state.seen)
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList])
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList])
  const view = viewStore.use((current) => current)
  const shownBot = shownBotStore.use((current) => current)
  const botsByPlace = botsStore.use((current) => current)
  const now = useNow()

  const online = useNetworkOnline()
  const host = hostPlace(places)
  const hostConnected = isConnected(host)
  const hostOnline = online && hostConnected
  const offlineMessage = hostConfigured ? offlineBannerMessage(online, host) : null
  const filteredSessions = useMemo(() => hostSessions(sessions), [sessions])
  const rows = useMemo(() => sidebarRows(filteredSessions.values(), pinned, collapsed), [filteredSessions, pinned, collapsed])
  const hostBots = botsByPlace.get("host")
  const bots = hostBots?.bots ?? []

  useEffect(() => {
    if (hostOnline && bots.length === 0 && hostBots?.providers == null) {
      void loadProviders("host")
    }
  }, [hostOnline, bots.length, hostBots?.providers])

  const noReadyProvider =
    hostOnline && hostBots?.providers != null && usableProviders(hostBots.providers).length === 0

  const panelRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const [dragState, setDragState] = useState(IDLE_DRAG)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const panel = panelRef.current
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
  }, [])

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
            className="mobile-safe-top mobile-safe-bottom relative z-10 flex h-full w-[min(84vw,312px)] flex-col border-r border-white/[0.09] bg-[#08080a] text-white shadow-[12px_0_40px_rgba(0,0,0,0.85)]"
            data-mobile-drawer-panel
            exit={{ x: -DRAWER_WIDTH, transition: DRAWER_SPRING }}
            initial={{ x: -DRAWER_WIDTH }}
            transition={dragState.dragging ? { duration: 0 } : DRAWER_SPRING}
          >
            <div className="flex h-13 shrink-0 items-center justify-between px-4">
              <div className="flex items-center gap-2.5">
                <MangoLogo className="size-6 shrink-0 text-white" />
                <span className="text-[17px] font-semibold tracking-tight text-white">Mango</span>
                {host ? (
                  <span className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-white/60">
                    <span className={cn("size-1.5 rounded-full", placeDot(host))} />
                    {host.label}
                  </span>
                ) : null}
              </div>
              <button
                aria-label="Close drawer"
                className="flex size-8 items-center justify-center rounded-lg text-white/55 transition-colors active:bg-white/[0.1] active:text-white"
                type="button"
                onClick={onClose}
              >
                <XIcon size={16} />
              </button>
            </div>

            <MobileOfflineBanner message={offlineMessage} />

            <div className="mobile-scroll min-h-0 flex-1 touch-pan-y overflow-y-auto px-2 pb-3">
              <div className="flex h-10 items-center justify-between px-2">
                <span className="text-[14px] font-medium text-white">Agents</span>
                <button
                  aria-label="New agent"
                  className="flex size-8 items-center justify-center rounded-lg text-white/60 transition-colors active:bg-white/[0.1] active:text-white disabled:opacity-35"
                  data-mobile-new-agent
                  disabled={!hostOnline}
                  type="button"
                  onClick={() => {
                    onClose()
                    onNewAgent()
                  }}
                >
                  <PlusIcon size={16} />
                </button>
              </div>

              <div className="flex flex-col gap-0.5" data-section="mobile-agents">
                {rows.length === 0 ? (
                  <p className="px-2.5 py-2 text-[13px] text-white/45">
                    {host === undefined
                      ? "Configure your Host to see agents."
                      : hostConnected
                        ? "No active agents on Host."
                        : `${host.label} is ${placeText(host)}.`}
                  </p>
                ) : (
                  rows.map((row) =>
                    row.kind === "section" ? (
                      <div
                        key={`section:${row.section}`}
                        className="mt-2.5 mb-1 flex items-center gap-2 px-2.5 text-[13px] text-white/45 first:mt-0.5"
                      >
                        <span>{row.title}</span>
                        <span className="tabular-nums text-white/35">{row.count}</span>
                      </div>
                    ) : (
                      <DrawerSessionRow
                        key={row.entry.key}
                        collapsed={row.collapsed}
                        entry={row.entry}
                        guides={row.guides}
                        hasChildren={row.hasChildren}
                        now={now}
                        selected={view === "terminals" && activeSessionKey === row.entry.key}
                        unseen={row.entry.session.lastActivityMs > (seen[row.entry.key] ?? 0)}
                        onSelect={(entry) => {
                          onSelectSession(entry)
                          onClose()
                        }}
                      />
                    ),
                  )
                )}
              </div>

              <div className="mt-4 border-t border-white/[0.08] pt-2">
                <div className="flex h-10 items-center justify-between px-2">
                  <span className="text-[14px] font-medium text-white">Bots</span>
                  <button
                    aria-label="New bot"
                    className="flex size-8 items-center justify-center rounded-lg text-white/60 transition-colors active:bg-white/[0.1] active:text-white disabled:opacity-35"
                    data-mobile-new-bot
                    disabled={!hostOnline}
                    type="button"
                    onClick={() => {
                      botEditorStore.set({ place: "host", bot: null })
                      onClose()
                    }}
                  >
                    <PlusIcon size={16} />
                  </button>
                </div>

                <div className="flex flex-col gap-0.5" data-section="mobile-bots">
                  {bots.length === 0 ? (
                    !hostOnline ? (
                      <p className="px-2.5 py-1.5 text-[13px] text-white/45">
                        {host ? `${host.label} is ${placeText(host)}.` : (offlineMessage ?? "Offline — reconnecting…")}
                      </p>
                    ) : noReadyProvider ? (
                      <NoReadyProvider className="px-2.5 py-1.5" />
                    ) : (
                      <p className="px-2.5 py-1.5 text-[13px] text-white/45">No bots yet.</p>
                    )
                  ) : (
                    bots.map((listed) => (
                      <DrawerBotRow
                        key={listed.bot.id}
                        listed={listed}
                        placeLabel={host?.label ?? "host"}
                        selected={view === "bots" && shownBot?.place === "host" && shownBot.bot === listed.bot.id}
                        onSelect={() => {
                          showBot("host", listed.bot.id)
                          onClose()
                        }}
                      />
                    ))
                  )}
                  {hostOnline && hostBots?.error ? (
                    <p className="px-2.5 py-1 text-[12px] break-words text-red-400" role="alert">
                      {hostBots.error}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>

            <nav aria-label="Primary sections" className="shrink-0 border-t border-white/[0.08] px-2 pt-2 pb-1">
              <div className="grid grid-cols-3 gap-1">
                {FOOTER_ITEMS.map(({ id, label, icon: Icon }) => {
                  const active = view === id
                  return (
                    <button
                      key={id}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition-colors active:bg-white/[0.1]",
                        active ? "bg-white/[0.1] text-white" : "text-white/55 hover:text-white",
                      )}
                      data-mobile-nav={id}
                      type="button"
                      onClick={() => {
                        viewStore.set(id)
                        onClose()
                      }}
                    >
                      <Icon size={17} />
                      <span>{label}</span>
                    </button>
                  )
                })}
              </div>
            </nav>
          </motion.aside>
        </div>
  )
}

export function MobileDrawer({
  open,
  activeSessionKey,
  hostConfigured = true,
  onClose,
  onSelectSession,
  onNewAgent,
}: {
  open: boolean
  activeSessionKey: SessionKey | null
  hostConfigured?: boolean
  onClose: () => void
  onSelectSession: (entry: SessionEntry) => void
  onNewAgent: () => void
}) {
  const online = useNetworkOnline()
  const hostConnected = placesStore.use((state) => isConnected(hostPlace(state.places)))
  const view = viewStore.use((current) => current)
  const anyReplying = botsStore.use((current) => current.get("host")?.bots.some((entry) => entry.replying) ?? false)

  useHostBotsRefresh(online && hostConnected, hostConfigured, open || view === "bots" || anyReplying)

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <MobileDrawerContent
          key="mobile-drawer"
          activeSessionKey={activeSessionKey}
          hostConfigured={hostConfigured}
          onClose={onClose}
          onNewAgent={onNewAgent}
          onSelectSession={onSelectSession}
        />
      ) : null}
    </AnimatePresence>
  )
}
