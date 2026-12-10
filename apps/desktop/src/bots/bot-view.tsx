import { RiRobot2Line } from "@remixicon/react"
import { useEffect, useRef } from "react"

import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { useBox } from "@/terminal/terminal-area"
import { TerminalPane } from "@/terminal/terminal-pane"

import { BotBrowserPip } from "./bot-browser-pip"
import { BotStatusAvatar } from "./bot-avatar"
import { botSubtitle, BotTerminalStart, useBotPanels, useBotTerminal, useBotViewed } from "./bot-terminal"
import { BotHeaderMenu, type BotHeaderMenuHandlers } from "./header-menu"
import type { ListedBot, Provider } from "./ipc"
import { botsStore, loadProviders, shownBotStore } from "./store"
export function BotHeaderActions({ onOpenTasks, onEditBot, onDeleteBot }: Omit<BotHeaderMenuHandlers, "onOpenScreen">) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <BotHeaderMenu onDeleteBot={onDeleteBot} onEditBot={onEditBot} onOpenTasks={onOpenTasks} />
    </div>
  )
}

function TerminalBody({ place, session, focused }: { place: PlaceId; session: number; focused: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBox(ref)
  return (
    <div ref={ref} className="min-h-0 flex-1">
      <TerminalPane box={box ?? undefined} focused={focused} place={place} session={session} />
    </div>
  )
}

function BotPane({ place, listed, providers }: { place: PlaceId; listed: ListedBot; providers: readonly Provider[] | null }) {
  const { bot } = listed
  const terminal = useBotTerminal(place, listed.terminal)
  const { handlers, dialogs, openScreen, screenOpen, covered } = useBotPanels(place, bot)
  useBotViewed(place, bot.id, listed.terminal)
  const canBrowse = placesStore.use((state) => state.displays.has(place))
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bot-state={terminal?.session.state ?? "idle"}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
        <BotStatusAvatar avatar={bot.spec.avatar} size={40} state={terminal?.session.state ?? "idle"} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{bot.spec.name}</p>
          <p className="truncate text-[12px] text-text-secondary">{botSubtitle(bot, providers)}</p>
        </div>
        <BotHeaderActions {...handlers} />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {terminal === undefined ? (
          <div className="min-h-0 flex-1">
            <BotTerminalStart bot={bot} place={place} />
          </div>
        ) : (
          <TerminalBody focused={!covered} place={place} session={terminal.session.id} />
        )}
        {!screenOpen && <BotBrowserPip bot={bot.id} paused={!canBrowse} place={place} onOpen={openScreen} />}
      </div>
      {dialogs}
    </div>
  )
}

export function BotView() {
  const shown = shownBotStore.use((current) => current)
  const placeBots = botsStore.use((current) => (shown === null ? undefined : current.get(shown.place)))
  const listedBot = placeBots?.bots.find((listed) => listed.bot.id === shown?.bot)
  const needsProviders = shown !== null && placeBots !== undefined && placeBots.providers === null
  useEffect(() => {
    if (needsProviders) void loadProviders(shown.place)
  }, [needsProviders, shown])

  return (
    <section className="flex h-full flex-col" data-screen="bots">
      {shown === null || listedBot === undefined ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-text-secondary">
          <RiRobot2Line size={32} />
          <p>Choose an agent in the sidebar, or add one with +.</p>
        </div>
      ) : (
        <BotPane
          key={`${shown.place}-${String(listedBot.bot.id)}`}
          listed={listedBot}
          place={shown.place}
          providers={placeBots?.providers ?? null}
        />
      )}
    </section>
  )
}
