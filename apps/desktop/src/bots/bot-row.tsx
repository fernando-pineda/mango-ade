import { RiArrowRightSLine } from "@remixicon/react"
import { useEffect, useMemo } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { Collapsible, CollapsibleTrigger } from "@/components/base/collapsible/collapsible"
import type { PlaceId, PlaceSnapshot, Session } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { useDocumentVisible } from "@/lib/visibility"
import { botRollupIndicator, botRollupSection, type BotEntry } from "@/sidebar/rows"
import { ROW_START, rowClass, TreeLines } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore, sessionKey, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot } from "@/state/workspace"

import { BotStatusAvatar } from "./bot-avatar"
import type { Bot } from "./ipc"
import {
  BOTS_INTERVAL_MS,
  botActivityStore,
  botDeletionStore,
  botEditorStore,
  botKey,
  botSeenStore,
  botsStore,
  botWorkerStore,
  isBotUnseen,
  keepPlaces,
  refreshBots,
  shownBotStore,
  showBot,
  type PlaceBots,
  type ShownBot,
} from "./store"

const AVATAR = 18

export function useBotsRefresh(places: readonly PlaceId[]) {
  const key = places.join(",")
  const visible = useDocumentVisible()
  useEffect(() => {
    const connected = key === "" ? [] : key.split(",")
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

export function collectBotEntries(
  places: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, PlaceBots>,
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  activityMap: Readonly<Record<string, number>>,
  seenMap: Readonly<Record<string, number>>,
  shown: ShownBot | null,
  botsShown: boolean,
  includeDisconnected = false,
): BotEntry[] {
  const visible = includeDisconnected ? places : places.filter(isConnected)
  return visible.flatMap((snapshot) =>
    (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => {
      const key = botKey(snapshot.place, listed.bot.id)
      const selected = botsShown && shown?.place === snapshot.place && shown.bot === listed.bot.id
      return {
        key,
        place: snapshot.place,
        placeLabel: snapshot.label,
        listed,
        avatarState:
          (listed.terminal === null ? undefined : sessions.get(sessionKey(snapshot.place, listed.terminal)))?.session.state ??
          "idle",
        unseen: isBotUnseen(snapshot.place, listed.bot.id, selected, activityMap, seenMap),
      }
    }),
  )
}

export function useBotEntries(): BotEntry[] {
  const places = placesStore.use((state) => state.places)
  const byPlace = botsStore.use((current) => current)
  const sessions = placesStore.use((state) => state.sessions)
  const activityMap = botActivityStore.use((current) => current)
  const seenMap = botSeenStore.use((current) => current)
  const shown = shownBotStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  return useMemo(
    () => collectBotEntries(places, byPlace, sessions, activityMap, seenMap, shown, botsShown),
    [places, byPlace, sessions, activityMap, seenMap, shown, botsShown],
  )
}

export type BotMenuAction = {
  id: "worker" | "pin" | "edit" | "delete"
  label: string
  run: () => void
  destructive?: boolean
}

export function botMenuActions(place: PlaceId, bot: Bot, pinned: boolean): BotMenuAction[] {
  return [
    {
      id: "worker",
      label: "New worker",
      run: () => {
        botWorkerStore.set({ place, bot })
      },
    },
    {
      id: "pin",
      label: pinned ? "Unpin" : "Pin",
      run: () => {
        togglePinBot(place, bot.id)
      },
    },
    {
      id: "edit",
      label: "Edit",
      run: () => {
        botEditorStore.set({ place, bot })
      },
    },
    {
      id: "delete",
      label: "Delete",
      destructive: true,
      run: () => {
        botDeletionStore.set({ place, bot })
      },
    },
  ]
}

export function BotContextMenu({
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
  children: React.ReactNode
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className={triggerClassName}>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {botMenuActions(place, bot, pinned).map((action) => (
          <ContextMenuItem
            key={action.id}
            variant={action.destructive ? "destructive" : undefined}
            onClick={action.run}
          >
            {action.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function BotRow({
  entry,
  workers,
  selected,
  entering,
  pinned = false,
  hasWorkers,
  collapsed,
  onToggleCollapse,
}: {
  entry: BotEntry
  workers: readonly Session[]
  selected: boolean
  entering: boolean
  pinned?: boolean
  hasWorkers: boolean
  collapsed: boolean
  onToggleCollapse: () => void
}) {
  const { place, listed, avatarState, unseen } = entry
  const { bot } = listed
  const rollup = botRollupSection(entry, workers)
  return (
    <BotContextMenu bot={bot} pinned={pinned} place={place} triggerClassName="block h-full">
      <Collapsible
        className={rowClass(selected, entering)}
        data-bot={entry.key}
        data-bot-avatar-state={avatarState}
        data-bot-state={rollup}
        data-bot-unseen={unseen ? "true" : undefined}
        open={!collapsed}
        style={{ paddingLeft: ROW_START }}
        title={bot.spec.name}
        onOpenChange={onToggleCollapse}
        onClick={() => {
          showBot(place, bot.id)
        }}
      >
        <TreeLines guides={[]} open={hasWorkers && !collapsed} />
        <BotStatusAvatar avatar={bot.spec.avatar} size={AVATAR} state={avatarState} stillWhenIdle />
        <span className="min-w-0 flex-1 truncate">{bot.spec.name}</span>
        <span className="shrink-0 text-[11px] text-text-secondary">{entry.placeLabel}</span>
        {hasWorkers ? (
          <CollapsibleTrigger
            aria-label={collapsed ? "Expand workers" : "Collapse workers"}
            className="flex size-4 shrink-0 items-center justify-center rounded text-text-secondary transition-colors duration-100 hover:bg-background-tertiary-default hover:text-text-primary data-panel-open:[&_svg]:rotate-90 [&_svg]:transition-transform [&_svg]:duration-150 motion-reduce:[&_svg]:transition-none"
            onClick={(event) => {
              event.stopPropagation()
            }}
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
          >
            <RiArrowRightSLine size={12} />
          </CollapsibleTrigger>
        ) : null}
        <StateIndicator state={botRollupIndicator(entry, workers)} />
      </Collapsible>
    </BotContextMenu>
  )
}

