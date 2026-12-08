import { useEffect, useRef } from "react"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { Button } from "@/components/ui/button"
import type { PlaceId } from "@/lib/ipc"
import { useBox } from "@/terminal/terminal-area"
import { TerminalPane } from "@/terminal/terminal-pane"

import { BotStatusAvatar } from "./bot-avatar"
import { botSubtitle, BotTerminalStart, useBotPanels, useBotTerminal, useBotViewed } from "./bot-terminal"
import { BotHeaderMenu, type BotHeaderMenuHandlers } from "./header-menu"
import type { ListedBot, Provider } from "./ipc"
import { botsStore, loadProviders, shownBotStore } from "./store"
export function BotHeaderActions(handlers: BotHeaderMenuHandlers) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button aria-label="View screen" size="icon-sm" title="View screen" type="button" variant="ghost" onClick={handlers.onOpenScreen}>
        <MaximizeIcon animateOnHover size={14} />
      </Button>
      <BotHeaderMenu {...handlers} />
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
  const { handlers, dialogs, covered } = useBotPanels(place, bot)
  useBotViewed(place, bot.id, listed.terminal)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bot-state={terminal?.session.state ?? "idle"}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
        <BotStatusAvatar avatar={bot.spec.avatar} size={40} state={terminal?.session.state ?? "idle"} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{bot.spec.name}</p>
          <p className="truncate text-[12px] text-muted-foreground">{botSubtitle(bot, providers)}</p>
        </div>
        <BotHeaderActions {...handlers} />
      </div>
      {terminal === undefined ? (
        <div className="min-h-0 flex-1">
          <BotTerminalStart bot={bot} place={place} />
        </div>
      ) : (
        <TerminalBody focused={!covered} place={place} session={terminal.session.id} />
      )}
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
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
          <BotIcon animate loop size={32} />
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
