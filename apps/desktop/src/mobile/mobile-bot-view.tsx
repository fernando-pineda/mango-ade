import { RiRobot2Line } from "@remixicon/react"
import { useEffect } from "react"

import { BotStatusAvatar } from "@/bots/bot-avatar"
import { botSubtitle, BotTerminalStart, useBotPanels, useBotTerminal, useBotViewed } from "@/bots/bot-terminal"
import { BotHeaderMenu } from "@/bots/header-menu"
import type { ListedBot, Provider } from "@/bots/ipc"
import { botsStore, loadProviders, shownBotStore } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { placesStore } from "@/state/places"

import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces } from "./mobile-places"
import { useReconnectablePlaces } from "./mobile-reconnect"
import { MobileSessionInput } from "./mobile-session-input"
import { MobileTerminal } from "./mobile-terminal"

function LoadedBotPane({
  place,
  listed,
  providers,
  offline,
  offlineMessage,
  reconnect,
  resizePaused,
  onOpenDrawer,
}: {
  place: PlaceId
  listed: ListedBot
  providers: readonly Provider[] | null
  offline: boolean
  offlineMessage: string | null
  reconnect: readonly PlaceId[]
  resizePaused: boolean
  onOpenDrawer: () => void
}) {
  const { bot } = listed
  const terminal = useBotTerminal(place, listed.terminal)
  const { handlers, dialogs } = useBotPanels(place, bot)
  useBotViewed(place, bot.id, listed.terminal)
  const state = terminal?.session.state ?? "idle"
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-bot-state={state} data-screen="mobile-bot">
      <MobileHeader
        leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={state} stillWhenIdle />}
        subtitle={botSubtitle(bot, providers)}
        title={bot.spec.name}
        trailing={<BotHeaderMenu disabled={offline} tone="mobile" {...handlers} />}
        onOpenDrawer={onOpenDrawer}
      />
      <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />
      {terminal === undefined ? (
        <div className="min-h-0 flex-1">
          <BotTerminalStart bot={bot} disabled={offline} place={place} />
        </div>
      ) : (
        <>
          <MobileTerminal paused={resizePaused} place={place} session={terminal.session.id} />
          <MobileSessionInput entry={terminal} name={bot.spec.name} offline={offline} />
        </>
      )}
      {dialogs}
    </div>
  )
}

export function MobileBotView({
  resizePaused = false,
  restoring = false,
  onOpenDrawer,
}: {
  resizePaused?: boolean
  restoring?: boolean
  onOpenDrawer: () => void
}) {
  const online = useNetworkOnline()
  const places = placesStore.use((state) => state.places)
  const shown = shownBotStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const remotes = remotePlaces(places)
  const shownPlace = shown?.place
  const placeSnapshot = places.find((snapshot) => snapshot.place === shownPlace)
  const bannerTarget = shownPlace === undefined ? remotes : placeSnapshot
  const offlineMessage = offlineBannerMessage(online, bannerTarget)
  const reconnect = useReconnectablePlaces(online, bannerTarget)
  const offline = offlineMessage !== null
  const placeBots = shownPlace === undefined ? undefined : byPlace.get(shownPlace)
  const activeListedBot =
    shown !== null ? (placeBots?.bots.find((listed) => listed.bot.id === shown.bot) ?? null) : null
  const providers = placeBots?.providers ?? null

  useEffect(() => {
    if (!offline && activeListedBot !== null && shownPlace !== undefined && providers === null) {
      void loadProviders(shownPlace)
    }
  }, [offline, activeListedBot, providers, shownPlace])

  if (shown === null || activeListedBot === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-bot-empty">
        <MobileHeader title="Agents" onOpenDrawer={onOpenDrawer} />
        <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-text-secondary">
          <RiRobot2Line size={28} />
          <p className="text-body-regular">
            {restoring ? "Opening your agent…" : "Select an agent from the drawer to open its terminal."}
          </p>
        </div>
      </div>
    )
  }

  return (
    <LoadedBotPane
      key={`${shown.place}-${String(shown.bot)}`}
      listed={activeListedBot}
      offline={offline}
      offlineMessage={offlineMessage}
      place={shown.place}
      reconnect={reconnect}
      providers={providers}
      resizePaused={resizePaused}
      onOpenDrawer={onOpenDrawer}
    />
  )
}
