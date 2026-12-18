import { RiRobot2Line } from "@remixicon/react"
import { useEffect, useRef } from "react"

import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { BotBrowserPip } from "./bot-browser-pip"
import { BotStatusAvatar } from "./bot-avatar"
import { BotGalleryToggle, BotImageGallery, GALLERY_PANEL_ID } from "./bot-image-gallery"
import { botSubtitle, useBotPanels, useBotViewed } from "./bot-panels"
import { chatAvatarState, ChatTranscript, DesktopComposer, useBotChat } from "./chat"
import { BotSidebarPanel, BotSidebarRail, BotSidebarToggle } from "./bot-sidebar"
import { GroupPane } from "./group-view"
import type { ListedBot, Provider } from "./ipc"
import { botGalleryStore, botSidebarStore, botsStore, loadProviders, organizationStore, shownBotStore, shownGroupStore } from "./store"

function BotPane({
  place,
  listed,
  providers,
  providersError,
}: {
  place: PlaceId
  listed: ListedBot
  providers: readonly Provider[] | null
  providersError: string | null
}) {
  const { bot } = listed
  const chat = useBotChat(place, bot.id, listed.replying)
  const { handlers, dialogs, openScreen, screenOpen } = useBotPanels(place, bot)
  useBotViewed(place, bot.id)
  const canBrowse = placesStore.use((state) => state.displays.has(place))
  const state = chatAvatarState(chat)
  const sidebarOpen = botSidebarStore.use((open) => open)
  const galleryOpen = botGalleryStore.use((open) => open) && !sidebarOpen
  const toggle = useRef<HTMLButtonElement>(null)
  const closeSidebar = () => {
    botSidebarStore.set(false)
    toggle.current?.focus()
  }
  return (
    <div className="flex min-h-0 flex-1" data-bot-state={state}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b border-separator-border px-4 py-2">
          <BotStatusAvatar avatar={bot.spec.avatar} size={40} state={state} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-body-medium text-text-primary">{bot.spec.name}</p>
            <p className="truncate text-caption-1-regular text-text-secondary">{botSubtitle(bot, providers)}</p>
          </div>
          <BotGalleryToggle
            open={galleryOpen}
            onToggle={() => {
              botSidebarStore.set(false)
              botGalleryStore.set(!galleryOpen)
            }}
          />
          <BotSidebarToggle
            ref={toggle}
            open={sidebarOpen}
            onToggle={() => {
              botGalleryStore.set(false)
              botSidebarStore.set(!sidebarOpen)
            }}
          />
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <ChatTranscript bot={bot} chat={chat} place={place} />
          <DesktopComposer bot={bot} chat={chat} place={place} />
          {!screenOpen && !sidebarOpen && !galleryOpen && <BotBrowserPip bot={bot.id} paused={!canBrowse} place={place} onOpen={openScreen} />}
        </div>
      </div>
      <BotSidebarRail id={GALLERY_PANEL_ID} label="Images" open={galleryOpen}>
        <BotImageGallery
          bot={bot}
          columns={3}
          place={place}
          providers={providers}
          onClose={() => {
            botGalleryStore.set(false)
          }}
        />
      </BotSidebarRail>
      <BotSidebarRail open={sidebarOpen}>
        <BotSidebarPanel
          bot={bot}
          canBrowse={canBrowse && sidebarOpen && !screenOpen}
          handlers={handlers}
          place={place}
          providers={providers}
          providersError={providersError}
          onClose={closeSidebar}
        />
      </BotSidebarRail>
      {dialogs}
    </div>
  )
}

export function BotView() {
  const shownGroup = shownGroupStore.use((current) => current)
  const listedGroup = organizationStore.use((current) =>
    shownGroup === null ? undefined : current.get(shownGroup.place)?.groups.find((listed) => listed.group.id === shownGroup.group),
  )
  const shown = shownBotStore.use((current) => current)
  const placeBots = botsStore.use((current) => (shown === null ? undefined : current.get(shown.place)))
  const listedBot = placeBots?.bots.find((listed) => listed.bot.id === shown?.bot)
  const needsProviders = shown !== null && placeBots !== undefined && placeBots.providers === null
  useEffect(() => {
    if (needsProviders) void loadProviders(shown.place)
  }, [needsProviders, shown])

  return (
    <section className="flex h-full flex-col" data-screen="bots">
      {shownGroup !== null && listedGroup !== undefined ? (
        <GroupPane key={`${shownGroup.place}-group-${String(shownGroup.group)}`} listed={listedGroup} place={shownGroup.place} />
      ) : shown === null || listedBot === undefined ? (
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
          providersError={placeBots?.providersError ?? null}
        />
      )}
    </section>
  )
}
