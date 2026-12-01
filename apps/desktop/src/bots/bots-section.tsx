import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { placeIdSchema, type PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { useDocumentVisible } from "@/lib/visibility"
import {
  botIndicatorState,
  botSidebarRows,
  pinnedBotEntries,
  SECTION_HEIGHT,
  type BotEntry,
  type BotSidebarRow,
} from "@/sidebar/rows"
import { SectionHeader } from "@/sidebar/section-header"
import { ROW_GAP, ROW_HEIGHT, ROW_START, rowClass } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot, workspaceStore } from "@/state/workspace"

import { BotStatusAvatar } from "./bot-avatar"
import { NoReadyProvider } from "./bot-dialog"
import type { Bot } from "./ipc"
import {
  BOTS_INTERVAL_MS,
  botActivityStore,
  botAvatarStateStore,
  botDeletionStore,
  botEditorStore,
  botKey,
  botSeenStore,
  botsStore,
  isBotUnseen,
  keepPlaces,
  loadProviders,
  refreshBots,
  resolveBotAvatarState,
  shownBotStore,
  showBot,
  usableProviders,
} from "./store"

const AVATAR = 18
const PINNED_AVATAR = 36

function botRowKey(row: BotSidebarRow): string {
  return row.kind === "section" ? `section:${row.section}` : row.entry.key
}

function useBotsRefresh(places: readonly PlaceId[]) {
  const key = places.join(",")
  const visible = useDocumentVisible()
  useEffect(() => {
    const connected = placeIdSchema.options.filter((place) => key.split(",").includes(place))
    keepPlaces(connected)
    if (!visible) return
    const refresh = () => {
      for (const place of connected) void refreshBots(place)
    }
    refresh()
    const timer = setInterval(refresh, BOTS_INTERVAL_MS)
    window.addEventListener("focus", refresh)
    window.addEventListener("online", refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", refresh)
      window.removeEventListener("online", refresh)
    }
  }, [key, visible])
}

function BotContextMenu({
  place,
  bot,
  pinned,
  triggerClassName,
  children,
}: {
  place: PlaceId
  bot: Bot
  pinned: boolean
  triggerClassName?: string
  children: ReactNode
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className={triggerClassName}>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onClick={() => {
            togglePinBot(place, bot.id)
          }}
        >
          {pinned ? "Unpin" : "Pin"}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => {
            botEditorStore.set({ place, bot })
          }}
        >
          Edit
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          onClick={() => {
            botDeletionStore.set({ place, bot })
          }}
        >
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function BotRow({
  entry,
  selected,
  entering,
  pinned = false,
}: {
  entry: BotEntry
  selected: boolean
  entering: boolean
  pinned?: boolean
}) {
  const { place, listed, avatarState, unseen } = entry
  const { bot } = listed
  return (
    <BotContextMenu bot={bot} pinned={pinned} place={place} triggerClassName="block h-full">
      <div
        className={rowClass(selected, entering)}
        data-bot={entry.key}
        data-bot-state={avatarState}
        data-bot-unseen={unseen ? "true" : undefined}
        style={{ paddingLeft: ROW_START }}
        onClick={() => {
          showBot(place, bot.id)
        }}
      >
        <BotStatusAvatar avatar={bot.spec.avatar} size={AVATAR} state={avatarState} stillWhenIdle />
        <span className="min-w-0 flex-1 truncate">{bot.spec.name}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{entry.placeLabel}</span>
        <StateIndicator state={botIndicatorState(avatarState, unseen)} />
      </div>
    </BotContextMenu>
  )
}

export function PinnedBotTile({ entry, selected }: { entry: BotEntry; selected: boolean }) {
  const { place, listed, avatarState, unseen } = entry
  const { bot } = listed
  return (
    <BotContextMenu bot={bot} pinned place={place} triggerClassName="block">
      <button
        className={cn(
          "relative flex w-full cursor-default flex-col items-center gap-1.5 rounded-lg border border-border/60 bg-background/40 px-2 py-2.5 text-center transition-colors duration-100 hover:border-border hover:bg-accent/60 active:bg-accent/80",
          selected && "border-foreground/25 bg-accent hover:bg-accent",
        )}
        data-bot-state={avatarState}
        data-bot-tile={entry.key}
        data-bot-unseen={unseen ? "true" : undefined}
        type="button"
        onClick={() => {
          showBot(place, bot.id)
        }}
      >
        <span className="absolute top-1.5 right-1.5">
          <StateIndicator state={botIndicatorState(avatarState, unseen)} />
        </span>
        <BotStatusAvatar avatar={bot.spec.avatar} size={PINNED_AVATAR} state={avatarState} stillWhenIdle />
        <div className="flex w-full min-w-0 flex-col items-center">
          <span className="w-full truncate text-[12px] leading-tight font-medium text-foreground">{bot.spec.name}</span>
          <span className="w-full truncate text-[10px] leading-tight text-muted-foreground">{entry.placeLabel}</span>
        </div>
      </button>
    </BotContextMenu>
  )
}

export function BotsSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  useBotsRefresh(connected.map((snapshot) => snapshot.place))
  const byPlace = botsStore.use((current) => current)
  const liveMap = botAvatarStateStore.use((current) => current)
  const activityMap = botActivityStore.use((current) => current)
  const seenMap = botSeenStore.use((current) => current)
  const shown = shownBotStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  const pinnedBots = workspaceStore.use((workspace) => workspace.pinnedBots)
  const entries = useMemo<BotEntry[]>(
    () =>
      places.filter(isConnected).flatMap((snapshot) =>
        (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => {
          const key = botKey(snapshot.place, listed.bot.id)
          const selected = botsShown && shown?.place === snapshot.place && shown.bot === listed.bot.id
          return {
            key,
            place: snapshot.place,
            placeLabel: snapshot.label,
            listed,
            avatarState: resolveBotAvatarState(snapshot.place, listed.bot.id, listed.replying, liveMap),
            unseen: isBotUnseen(snapshot.place, listed.bot.id, selected, activityMap, seenMap),
          }
        }),
      ),
    [places, byPlace, liveMap, activityMap, seenMap, botsShown, shown],
  )
  const pinnedSet = useMemo(() => new Set(pinnedBots), [pinnedBots])
  const pinnedEntries = useMemo(() => pinnedBotEntries(entries, pinnedBots), [entries, pinnedBots])
  const rows = useMemo(() => botSidebarRows(entries, pinnedSet), [entries, pinnedSet])
  const rowKeys = useMemo(() => new Set(rows.map(botRowKey)), [rows])
  const [shownKeys, setShownKeys] = useState(rowKeys)
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  if (shownKeys !== rowKeys) {
    setEntering(new Set([...rowKeys].filter((key) => !shownKeys.has(key))))
    setShownKeys(rowKeys)
  }
  const scroller = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const syncMargin = () => {
      const top = list.offsetTop || 0
      setScrollMargin((previous) => (previous === top ? previous : top))
    }
    syncMargin()
    if (typeof ResizeObserver === "undefined" || !pinnedRef.current) return
    const observer = new ResizeObserver(syncMargin)
    observer.observe(pinnedRef.current)
    return () => {
      observer.disconnect()
    }
  }, [pinnedEntries.length, rows.length])
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.kind === "section" ? SECTION_HEIGHT : ROW_HEIGHT),
    gap: ROW_GAP,
    overscan: 8,
    scrollMargin,
  })
  const empty = entries.length === 0
  const placeKey = connected.map((snapshot) => snapshot.place).join(",")
  useEffect(() => {
    if (!empty) return
    for (const place of placeIdSchema.options.filter((option) => placeKey.split(",").includes(option))) {
      if (botsStore.get().get(place)?.providers == null) void loadProviders(place)
    }
  }, [empty, placeKey])
  const providerLists = connected.map((snapshot) => byPlace.get(snapshot.place)?.providers)
  const noReadyProvider =
    providerLists.length > 0 && providerLists.every((providers) => providers != null && usableProviders(providers).length === 0)
  const errors = connected.flatMap((snapshot) => {
    const error = byPlace.get(snapshot.place)?.error
    return error == null ? [] : [`${snapshot.label}: ${error}`]
  })

  return (
    <>
      <SectionHeader
        addLabel="New bot"
        title="Bots"
        onAdd={() => {
          botEditorStore.set({ place: null, bot: null })
        }}
      />
      <div ref={scroller} className="relative min-h-0 overflow-y-auto px-1.5 pb-1" data-section="bots">
        {entries.length === 0 && errors.length === 0 ? (
          noReadyProvider ? (
            <NoReadyProvider className="px-2 py-1.5" />
          ) : (
            <p className="px-2 py-1.5 text-muted-foreground">No bots yet.</p>
          )
        ) : null}
        {pinnedEntries.length > 0 ? (
          <div ref={pinnedRef} className={cn("@container", rows.length > 0 && "pb-1.5")}>
            <div
              className="grid grid-cols-1 gap-1.5 @[210px]:grid-cols-2 @[340px]:grid-cols-3"
              data-pinned-bots-grid=""
            >
              {pinnedEntries.map((entry) => (
                <PinnedBotTile
                  key={entry.key}
                  entry={entry}
                  selected={botsShown && shown?.place === entry.place && shown.bot === entry.listed.bot.id}
                />
              ))}
            </div>
          </div>
        ) : null}
        <div ref={listRef} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index]
            if (!row) return null
            const key = botRowKey(row)
            return (
              <div
                key={key}
                className="absolute inset-x-0 top-0 transition-transform duration-150 ease-out motion-reduce:transition-none"
                style={{
                  height: item.size,
                  transform: `translateY(${String(item.start - virtualizer.options.scrollMargin)}px)`,
                }}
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
                  <BotRow
                    entering={entering.has(key)}
                    entry={row.entry}
                    selected={botsShown && shown?.place === row.entry.place && shown.bot === row.entry.listed.bot.id}
                  />
                )}
              </div>
            )
          })}
        </div>
        {errors.map((error) => (
          <p key={error} className="px-2 py-1 text-[12px] break-words text-destructive" role="alert">
            {error}
          </p>
        ))}
      </div>
    </>
  )
}
