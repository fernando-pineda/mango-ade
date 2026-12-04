import type { AvatarState } from "open-bot-avatar"
import { useEffect, useMemo } from "react"
import { ContextMenu, IconButton, Text, type DropdownMenuEntry } from "rift-ds"

import type { PlaceId, PlaceSnapshot, Session } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { useDocumentVisible } from "@/lib/visibility"
import { botRollupIndicator, botRollupSection, type BotEntry } from "@/sidebar/rows"
import { ROW_START, TreeLines } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot } from "@/state/workspace"

import { BotStatusAvatar } from "./bot-avatar"
import "@/sidebar/sidebar.css"

import "./bots.css"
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
  botWorkerStore,
  isBotUnseen,
  keepPlaces,
  refreshBots,
  resolveBotAvatarState,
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
  liveMap: ReadonlyMap<string, AvatarState>,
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
        avatarState: resolveBotAvatarState(snapshot.place, listed.bot.id, listed.replying, liveMap),
        unseen: isBotUnseen(snapshot.place, listed.bot.id, selected, activityMap, seenMap),
      }
    }),
  )
}

export function useBotEntries(): BotEntry[] {
  const places = placesStore.use((state) => state.places)
  const byPlace = botsStore.use((current) => current)
  const liveMap = botAvatarStateStore.use((current) => current)
  const activityMap = botActivityStore.use((current) => current)
  const seenMap = botSeenStore.use((current) => current)
  const shown = shownBotStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  return useMemo(
    () => collectBotEntries(places, byPlace, liveMap, activityMap, seenMap, shown, botsShown),
    [places, byPlace, liveMap, activityMap, seenMap, shown, botsShown],
  )
}

export type BotMenuAction = {
  id: "worker" | "pin" | "edit" | "delete"
  label: string
  icon: string
  run: () => void
  destructive?: boolean
}

export function botMenuActions(place: PlaceId, bot: Bot, pinned: boolean): BotMenuAction[] {
  return [
    {
      id: "worker",
      label: "New worker",
      icon: "add",
      run: () => {
        botWorkerStore.set({ place, bot })
      },
    },
    {
      id: "pin",
      label: pinned ? "Unpin" : "Pin",
      icon: "keep",
      run: () => {
        togglePinBot(place, bot.id)
      },
    },
    {
      id: "edit",
      label: "Edit",
      icon: "edit",
      run: () => {
        botEditorStore.set({ place, bot })
      },
    },
    {
      id: "delete",
      label: "Delete",
      icon: "delete",
      destructive: true,
      run: () => {
        botDeletionStore.set({ place, bot })
      },
    },
  ]
}

export function botMenuEntries(actions: readonly BotMenuAction[]): DropdownMenuEntry[] {
  return actions.map((action) => ({
    label: action.label,
    icon: action.icon,
    destructive: action.destructive,
    onClick: action.run,
  }))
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
    <ContextMenu aria-label="Bot actions" className="bots-menu" items={botMenuEntries(botMenuActions(place, bot, pinned))} size="compact">
      <div
        className="session-row"
        data-bot={entry.key}
        data-bot-avatar-state={avatarState}
        data-bot-state={rollup}
        data-bot-unseen={unseen ? "true" : undefined}
        data-entering={entering ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        style={{ paddingLeft: ROW_START }}
        title={bot.spec.name}
        onClick={() => {
          showBot(place, bot.id)
        }}
      >
        <TreeLines guides={[]} open={hasWorkers && !collapsed} />
        <BotStatusAvatar avatar={bot.spec.avatar} size={AVATAR} state={avatarState} stillWhenIdle />
        <Text truncate as="span" className="session-row-name">
          {bot.spec.name}
        </Text>
        <Text as="span" className="session-row-place" tier="caption" tone="neutral">
          {entry.placeLabel}
        </Text>
        {hasWorkers ? (
          <IconButton
            aria-expanded={!collapsed}
            icon={collapsed ? "chevron_right" : "expand_more"}
            label={collapsed ? "Expand workers" : "Collapse workers"}
            size="compact"
            tooltip={false}
            variant="tertiary"
            onClick={(event) => {
              event.stopPropagation()
              onToggleCollapse()
            }}
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
          />
        ) : null}
        <StateIndicator state={botRollupIndicator(entry, workers)} />
      </div>
    </ContextMenu>
  )
}

