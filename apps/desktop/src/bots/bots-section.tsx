import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useMemo, useRef, useState } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { placeIdSchema, type PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { useDocumentVisible } from "@/lib/visibility"
import {
  botIndicatorState,
  botSidebarRows,
  SECTION_HEIGHT,
  type BotEntry,
  type BotSidebarRow,
} from "@/sidebar/rows"
import { SectionHeader } from "@/sidebar/section-header"
import { ROW_GAP, ROW_HEIGHT, ROW_START, rowClass } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { BotStatusAvatar } from "./bot-avatar"
import { NoReadyProvider } from "./bot-dialog"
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

export function BotRow({
  entry,
  selected,
  entering,
}: {
  entry: BotEntry
  selected: boolean
  entering: boolean
}) {
  const { place, listed, avatarState, unseen } = entry
  const { bot } = listed
  return (
    <ContextMenu>
      <ContextMenuTrigger className="block h-full">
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
      </ContextMenuTrigger>
      <ContextMenuContent>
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
  const rows = useMemo(() => botSidebarRows(entries), [entries])
  const rowKeys = useMemo(() => new Set(rows.map(botRowKey)), [rows])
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
      <div ref={scroller} className="min-h-0 overflow-y-auto px-1.5 pb-1" data-section="bots">
        {entries.length === 0 && errors.length === 0 ? (
          noReadyProvider ? (
            <NoReadyProvider className="px-2 py-1.5" />
          ) : (
            <p className="px-2 py-1.5 text-muted-foreground">No bots yet.</p>
          )
        ) : null}
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index]
            if (!row) return null
            const key = botRowKey(row)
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
