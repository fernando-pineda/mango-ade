import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useRef, useState } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { placeIdSchema, type PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { useDocumentVisible } from "@/lib/visibility"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { SectionHeader } from "@/sidebar/section-header"
import { ROW_GAP, ROW_HEIGHT, ROW_START, rowClass } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"

import { BotAvatar } from "./bot-avatar"
import { NoReadyProvider } from "./bot-dialog"
import type { ListedBot } from "./ipc"
import {
  BOTS_INTERVAL_MS,
  botDeletionStore,
  botEditorStore,
  botsStore,
  clearChat,
  keepPlaces,
  loadProviders,
  refreshBots,
  shownBotStore,
  showBot,
  usableProviders,
} from "./store"

const AVATAR = 18

type BotEntry = { place: PlaceId; placeLabel: string; listed: ListedBot }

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

function BotRow({ entry, selected, onFailure }: { entry: BotEntry; selected: boolean; onFailure: (reason: string | null) => void }) {
  const { place, listed } = entry
  const { bot } = listed
  return (
    <ContextMenu>
      <ContextMenuTrigger className="block h-full">
        <div
          className={rowClass(selected, false)}
          data-bot={`${place}:${String(bot.id)}`}
          style={{ paddingLeft: ROW_START }}
          onClick={() => {
            showBot(place, bot.id)
          }}
        >
          <BotAvatar avatar={bot.spec.avatar} size={AVATAR} still />
          <span className="min-w-0 flex-1 truncate">{bot.spec.name}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{entry.placeLabel}</span>
          <StateIndicator state={listed.replying ? "working" : "idle"} />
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
          onClick={() => {
            onFailure(null)
            clearChat(place, bot.id).catch((failure: unknown) => {
              onFailure(`Could not clear ${bot.spec.name}: ${String(failure)}`)
            })
          }}
        >
          Clear chat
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
  const shown = shownBotStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  const [failure, setFailure] = useState<string | null>(null)
  const entries: BotEntry[] = connected.flatMap((snapshot) =>
    (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => ({ place: snapshot.place, placeLabel: snapshot.label, listed })),
  )
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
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
            const entry = entries[item.index]
            if (!entry) return null
            return (
              <div
                key={`${entry.place}:${String(entry.listed.bot.id)}`}
                className="absolute inset-x-0 top-0"
                style={{ height: item.size, transform: `translateY(${String(item.start)}px)` }}
              >
                <BotRow
                  entry={entry}
                  selected={botsShown && shown?.place === entry.place && shown.bot === entry.listed.bot.id}
                  onFailure={setFailure}
                />
              </div>
            )
          })}
        </div>
        {[...errors, ...(failure === null ? [] : [failure])].map((error) => (
          <p key={error} className="px-2 py-1 text-[12px] break-words text-destructive" role="alert">
            {error}
          </p>
        ))}
      </div>
    </>
  )
}
