import { RiRobot2Line } from "@remixicon/react"
import { useEffect } from "react"

import { BotStatusAvatar } from "@/bots/bot-avatar"
import { BotGalleryToggle, BotImageGallery, GALLERY_PANEL_ID } from "@/bots/bot-image-gallery"
import { botSubtitle, useBotPanels, useBotViewed } from "@/bots/bot-panels"
import { useAgentSuggestions } from "@/bots/agent-mention-input"
import { chatAvatarState, ChatTranscript, QueuedMessages, useBotChat, useChatActions } from "@/bots/chat"
import { isChatBusy } from "@/bots/chat-store"
import { useBotDraft, useBotDraftFiles } from "@/bots/drafts"
import { ReplyPreview } from "@/bots/chat-bubble"
import { VoiceControls, VoiceHalo, VoiceLiveStatus, VoiceModeButton } from "@/bots/voice-mode"
import { useVoicePhase } from "@/bots/voice-store"
import { BotModelMenu } from "@/bots/model-menu"
import { setReplyTarget, useReplyTarget } from "@/bots/reply"
import { BotSidebarPanel, BotSidebarSheet, BotSidebarToggle } from "@/bots/bot-sidebar"
import type { ListedBot, Provider } from "@/bots/ipc"
import { botGalleryStore, botKey, botSidebarStore, botsStore, loadProviders, organizationStore, shownBotStore, shownGroupStore } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { placesStore } from "@/state/places"

import { MobileComposer } from "./mobile-composer"
import { MobileGroupPane } from "./mobile-group-view"
import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces } from "./mobile-places"
import { useOptimisticPlaces, useReconnectablePlaces } from "./mobile-reconnect"

function LoadedBotPane({
  place,
  listed,
  providers,
  providersError,
  offline,
  offlineMessage,
  reconnect,
  onOpenDrawer,
}: {
  place: PlaceId
  listed: ListedBot
  providers: readonly Provider[] | null
  providersError: string | null
  offline: boolean
  offlineMessage: string | null
  reconnect: readonly PlaceId[]
  onOpenDrawer: () => void
}) {
  const { bot } = listed
  const chat = useBotChat(place, bot.id, listed.replying)
  const draft = useBotDraft(place, bot.id)
  const draftFiles = useBotDraftFiles(place, bot.id)
  const { submit, stop, setDraft, setFiles, unqueue, steerQueued } = useChatActions(place, bot.id)
  const { handlers, dialogs, screenOpen, covered } = useBotPanels(place, bot)
  const sidebarOpen = botSidebarStore.use((open) => open)
  const galleryOpen = botGalleryStore.use((open) => open) && !sidebarOpen
  const canBrowse = placesStore.use((state) => state.displays.has(place))
  const suggestions = useAgentSuggestions(place, bot.id)
  useBotViewed(place, bot.id)
  useEffect(() => {
    if (!offline) return
    botSidebarStore.set(false)
    botGalleryStore.set(false)
  }, [offline])
  const state = chatAvatarState(chat)
  const busy = isChatBusy(chat)
  const reply = useReplyTarget(botKey(place, bot.id))
  const voice = useVoicePhase(place, bot.id)
  const talking = voice === "connecting" || voice === "live"
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-bot-state={state} data-screen="mobile-bot">
      <MobileHeader
        leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={state} stillWhenIdle />}
        subtitle={botSubtitle(bot, providers)}
        title={bot.spec.name}
        trailing={
          <>
            <BotGalleryToggle
              className="size-9"
              disabled={offline}
              open={galleryOpen}
              onToggle={() => {
                botSidebarStore.set(false)
                botGalleryStore.set(!galleryOpen)
              }}
            />
            <BotSidebarToggle
              className="size-9"
              disabled={offline}
              open={sidebarOpen}
              onToggle={() => {
                botGalleryStore.set(false)
                botSidebarStore.set(!sidebarOpen)
              }}
            />
          </>
        }
        onOpenDrawer={onOpenDrawer}
      />
      <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />
      <ChatTranscript bot={bot} chat={chat} offline={offline} place={place} />
      <MobileComposer
        attachmentTiles
        allowSubmitWhileBusy
        attachments={!talking}
        above={
          <>
            {reply === undefined ? null : (
              <ReplyPreview
                className="mb-2"
                place={place}
                target={reply}
                onCancel={() => {
                  setReplyTarget(botKey(place, bot.id), undefined)
                }}
              />
            )}
            <QueuedMessages className="mb-2" queue={chat.queue} replying={busy} onRemove={unqueue} onSteer={steerQueued} />
          </>
        }
        beforeSubmit={
          talking ? (
            <VoiceControls agent={bot.spec.name} bot={bot.id} className="size-9" place={place} />
          ) : (
            <VoiceModeButton agent={bot.spec.name} bot={bot.id} className="size-9" disabled={offline} place={place} />
          )
        }
        busy={busy}
        disabled={offline}
        field={voice === null ? undefined : <VoiceLiveStatus agent={bot.spec.name} bot={bot.id} place={place} />}
        files={draftFiles}
        frame={(input) => (
          <VoiceHalo bot={bot.id} place={place} radius={24}>
            {input}
          </VoiceHalo>
        )}
        mentions={{ place, suggestions }}
        placeholder={offline ? "Offline — waiting to reconnect" : `Ask ${bot.spec.name}`}
        status={chat.status === "sending" ? "submitted" : busy ? "streaming" : "ready"}
        submit={!talking}
        tools={offline || talking ? null : <BotModelMenu bot={bot.id} busy={busy} place={place} provider={bot.spec.provider} />}
        value={draft}
        onFilesChange={setFiles}
        onStop={stop}
        onSubmit={submit}
        onValueChange={setDraft}
      />
      <BotSidebarSheet
        covered={covered}
        id={GALLERY_PANEL_ID}
        label="Images"
        open={galleryOpen}
        onOpenChange={(open) => {
          botGalleryStore.set(open)
        }}
      >
        <BotImageGallery
          bot={bot}
          columns={2}
          disabled={offline}
          place={place}
          providers={providers}
          onClose={() => {
            botGalleryStore.set(false)
          }}
        />
      </BotSidebarSheet>
      <BotSidebarSheet
        covered={covered}
        open={sidebarOpen}
        onOpenChange={(open) => {
          botSidebarStore.set(open)
        }}
      >
        <BotSidebarPanel
          bot={bot}
          canBrowse={canBrowse && sidebarOpen && !screenOpen}
          handlers={handlers}
          place={place}
          providers={providers}
          providersError={providersError}
          onClose={() => {
            botSidebarStore.set(false)
          }}
        />
      </BotSidebarSheet>
      {dialogs}
    </div>
  )
}

export function MobileBotView({
  restoring = false,
  onOpenDrawer,
}: {
  restoring?: boolean
  onOpenDrawer: () => void
}) {
  const online = useNetworkOnline()
  const places = useOptimisticPlaces(placesStore.use((state) => state.places))
  const shown = shownBotStore.use((current) => current)
  const shownGroup = shownGroupStore.use((current) => current)
  const listedGroup = organizationStore.use((current) =>
    shownGroup === null ? undefined : current.get(shownGroup.place)?.groups.find((listed) => listed.group.id === shownGroup.group),
  )
  const byPlace = botsStore.use((current) => current)
  const remotes = remotePlaces(places)
  const shownPlace = listedGroup === undefined ? shown?.place : shownGroup?.place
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

  if (shownGroup !== null && listedGroup !== undefined) {
    return (
      <MobileGroupPane
        key={`${shownGroup.place}-group-${String(shownGroup.group)}`}
        listed={listedGroup}
        offline={offline}
        offlineMessage={offlineMessage}
        place={shownGroup.place}
        reconnect={reconnect}
        onOpenDrawer={onOpenDrawer}
      />
    )
  }

  if (shown === null || activeListedBot === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-bot-empty">
        <MobileHeader title="Agents" onOpenDrawer={onOpenDrawer} />
        <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-text-secondary">
          <RiRobot2Line size={28} />
          <p className="text-body-regular">
            {restoring ? "Opening your agent…" : "Select an agent from the drawer to open its chat."}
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
      providersError={placeBots?.providersError ?? null}
      onOpenDrawer={onOpenDrawer}
    />
  )
}
