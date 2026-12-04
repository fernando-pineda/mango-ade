import { useChat } from "@ai-sdk/react"
import { useEffect, useMemo, useState } from "react"
import { Banner, EmptyState, IconButton, Stack, StatusDot, Text } from "rift-ds"

import { useBotBackgroundSync, useBotChatLifecycle, useBotHistory, useNetworkOnline } from "@/bots/background-sync"
import { BotStatusAvatar } from "@/bots/bot-avatar"
import { avatarState, BotComposer, BotThread } from "@/bots/chat"
import type { BotUIMessage } from "@/bots/chunks"
import { useBotDraft } from "@/bots/drafts"
import type { Bot, Provider } from "@/bots/ipc"
import { BotApiErrorCard } from "@/bots/error-card"
import { COLD_LOAD_RETRY_DELAYS_MS, formatBotApiError } from "@/bots/error-format"
import { useBotErrorRecovery } from "@/bots/error-recovery"
import { BotQueuePanel } from "@/bots/queue-panel"
import { callStore, isVoiceConfigured, startCallWithBot, voiceSettingsCacheStore } from "@/bots/calls-store"
import { BotHeaderMenu } from "@/bots/header-menu"
import { ComposioDialog } from "@/bots/composio-dialog"
import { ScreenDialog } from "@/bots/screen-dialog"
import { TasksDialog } from "@/bots/tasks-dialog"
import {
  botDeletionStore,
  botEditorStore,
  botsStore,
  chatRevisionStore,
  loadProviders,
  shownBotStore,
} from "@/bots/store"
import { botTransport } from "@/bots/transport"
import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { settingsSectionStore, viewStore } from "@/state/view"

import "./mobile.css"
import { MobileComposerDock } from "./mobile-composer"
import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces } from "./mobile-places"

function MobileBotChat({
  place,
  bot,
  history,
  replying,
  revalidated,
  listedReplying,
  subtitle,
  offline,
  offlineMessage,
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
  history: BotUIMessage[]
  replying: BotUIMessage | null
  revalidated: boolean
  listedReplying: boolean
  subtitle: string
  offline: boolean
  offlineMessage: string | null
  onOpenDrawer: () => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, setMessages, sendMessage, status, error, stop, resumeStream, clearError } = useChat<BotUIMessage>({
    id: `mobile-${place}-${String(bot.id)}`,
    messages: history,
    transport,
  })
  const { activeReplying, stopTurn, resyncing } = useBotBackgroundSync({
    place,
    bot: bot.id,
    status,
    messages,
    history,
    initialReplying: replying,
    setMessages,
    resumeStream,
    stop,
    clearError,
  })
  const { text: draft, clear: clearDraft, updateText, textareaRef, syncSelection } = useBotDraft(place, bot.id)
  const [screenOpen, setScreenOpen] = useState(false)
  const [composioOpen, setComposioOpen] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const callBusy = callStore.use((current) => current.busy || current.call !== null)
  const voiceReady = voiceSettingsCacheStore.use((cache) => isVoiceConfigured(cache.get(place)))
  const running = status === "submitted" || status === "streaming"
  const watching = activeReplying !== null && !running && status !== "error"
  const pendingSyncBusy = !revalidated && listedReplying && !running && status !== "error"
  const state = avatarState(status, messages, watching || pendingSyncBusy)
  const busy = running || watching || pendingSyncBusy
  const { sendPrepared, activeError, retryFailedMessage, dismissError, onRetryAssistantError } =
    useBotErrorRecovery({
      messages,
      error,
      actionError,
      setActionError,
      sendMessage,
      clearError,
      busy,
      offline,
    })
  const { queue, submitMessage, pauseBeforeStop, pauseQueue, resumeQueue, clearQueue, removeQueuedItem } =
    useBotChatLifecycle({
      place,
      bot: bot.id,
      busy,
      status,
      state,
      revalidated,
      listedReplying,
      offline,
      holdQueue: resyncing,
      sendPrepared,
      clearDraft,
      onError: setActionError,
    })

  const showEmpty = messages.length === 0 && !watching && activeError === null

  function handleStop() {
    if (!busy || offline) return
    pauseBeforeStop()
    stopTurn(setActionError)
  }

  return (
    <Stack className="mobile-fill" data-bot-state={state} data-screen="mobile-bot">
      <MobileHeader
        leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={state} stillWhenIdle />}
        subtitle={subtitle}
        title={bot.spec.name}
        trailing={
          <Stack align="center" direction="row" gap="050">
            <IconButton
              data-bot-action="call-bot"
              disabled={voiceReady ? offline || callBusy : false}
              icon="call"
              label={voiceReady ? "Call bot" : "Set up voice calls"}
              variant="tertiary"
              onClick={() => {
                if (!voiceReady) {
                  settingsSectionStore.set("voice")
                  viewStore.set("settings")
                  return
                }
                setActionError(null)
                void startCallWithBot(place, bot.id).catch((failure: unknown) => {
                  setActionError(String(failure))
                })
              }}
            />
            <BotHeaderMenu
              disabled={offline}
              tone="mobile"
              onDeleteBot={() => {
                botDeletionStore.set({ place, bot })
              }}
              onEditBot={() => {
                botEditorStore.set({ place, bot })
              }}
              onOpenConnectMcps={() => {
                setComposioOpen(true)
              }}
              onOpenScreen={() => {
                setScreenOpen(true)
              }}
              onOpenTasks={() => {
                setTasksOpen(true)
              }}
            />
          </Stack>
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      {showEmpty ? (
        <Stack align="center" className="mobile-fill" justify="center">
          <EmptyState
            description={`Ask ${bot.spec.name} to check on your agents or prompt one.`}
            icon="smart_toy"
            title="No messages yet"
          />
        </Stack>
      ) : (
        <BotThread
          key={`${place}-${String(bot.id)}`}
          activeError={activeError}
          busy={busy}
          messages={messages}
          replying={watching ? activeReplying : null}
          retryDisabled={offline || busy}
          onDismissError={dismissError}
          onRetry={retryFailedMessage}
          onRetryAssistantError={onRetryAssistantError}
        />
      )}

      {offline && queue.items.length > 0 ? (
        <Banner data-mobile-offline-queue-notice="" icon="schedule_send" variant="warning">
          Pending offline — will send automatically when reconnected
        </Banner>
      ) : null}

      <BotQueuePanel
        queue={queue}
        onClear={clearQueue}
        onPause={pauseQueue}
        onRemoveItem={removeQueuedItem}
        onResume={resumeQueue}
      />

      <MobileComposerDock>
        <BotComposer
          mobile
          busy={busy}
          draft={draft}
          history={history}
          label={`Message ${bot.spec.name}`}
          placeholder={offline ? `Queue message for ${bot.spec.name} (offline)` : `Message ${bot.spec.name}`}
          stopDisabled={offline}
          textareaRef={textareaRef}
          onDraftChange={updateText}
          onSelectionChange={syncSelection}
          onStop={handleStop}
          onSubmit={submitMessage}
        />
      </MobileComposerDock>

      <ScreenDialog bot={bot} open={screenOpen} place={place} onOpenChange={setScreenOpen} />
      <ComposioDialog bot={bot} open={composioOpen} place={place} onOpenChange={setComposioOpen} />
      <TasksDialog bot={bot} open={tasksOpen} place={place} onOpenChange={setTasksOpen} />
    </Stack>
  )
}

function LoadedBotPane({
  place,
  bot,
  listedReplying,
  providers,
  offline,
  offlineMessage,
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
  listedReplying: boolean
  providers: readonly Provider[] | null
  offline: boolean
  offlineMessage: string | null
  onOpenDrawer: () => void
}) {
  const version = chatRevisionStore.use((current) => current)
  const history = useBotHistory(place, bot.id, version)
  const [coldRetry, setColdRetry] = useState<{ key: string; attempts: number }>({ key: "", attempts: 0 })
  const botScopeKey = `${place}-${String(bot.id)}`
  const retryAttempts = coldRetry.key === botScopeKey ? coldRetry.attempts : 0
  const coldError = history !== null && history.loaded === null ? history.error : null
  const coldErrorFormatted = coldError === null ? null : formatBotApiError(coldError)
  const autoRetryDelayMs =
    !offline &&
    coldErrorFormatted?.retryable === true &&
    retryAttempts < COLD_LOAD_RETRY_DELAYS_MS.length
      ? (COLD_LOAD_RETRY_DELAYS_MS[retryAttempts] ?? null)
      : null
  const retryHistory = history !== null && history.loaded === null && coldError !== null ? history.retry : null
  const historyRetrying = history?.retrying ?? false

  useEffect(() => {
    if (retryHistory === null || autoRetryDelayMs === null || historyRetrying) return
    const timer = globalThis.setTimeout(() => {
      setColdRetry({ key: botScopeKey, attempts: retryAttempts + 1 })
      retryHistory()
    }, autoRetryDelayMs)
    return () => {
      globalThis.clearTimeout(timer)
    }
  }, [autoRetryDelayMs, botScopeKey, historyRetrying, retryAttempts, retryHistory])

  const provider = providers?.find((candidate) => candidate.id === bot.spec.provider)?.label ?? bot.spec.provider
  const subtitle = bot.spec.model === null ? provider : `${provider} · ${bot.spec.model}`

  if (history === null) {
    return (
      <Stack className="mobile-fill" data-bot-state="thinking" data-screen="mobile-bot">
        <MobileHeader
          leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state="thinking" />}
          subtitle={subtitle}
          title={bot.spec.name}
          onOpenDrawer={onOpenDrawer}
        />
        <MobileOfflineBanner message={offlineMessage} />
        <Stack className="mobile-bot-loading">
          <Text tone="neutral">{offline ? "Offline — waiting to load chat history…" : "Loading…"}</Text>
        </Stack>
      </Stack>
    )
  }

  if (history.loaded === null) {
    const shellState = offline ? "idle" : history.retrying || autoRetryDelayMs !== null ? "thinking" : "blocked"
    const connectionStatusText = offline
      ? "Offline — waiting for Host to reconnect"
      : history.retrying
        ? "Host connected · Retrying…"
        : autoRetryDelayMs !== null
          ? "Host connected · Retrying automatically…"
          : "Host connected · Could not load chat"

    return (
      <Stack className="mobile-fill" data-bot-state={shellState} data-screen="mobile-bot">
        <MobileHeader
          leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={shellState} />}
          subtitle={subtitle}
          title={bot.spec.name}
          onOpenDrawer={onOpenDrawer}
        />
        <MobileOfflineBanner message={offlineMessage} />
        <Stack className="mobile-bot-failed" gap="300" justify="center">
          <StatusDot
            data-mobile-connection-status=""
            label={connectionStatusText}
            size="xs"
            variant={offline || history.retrying || autoRetryDelayMs !== null ? "warning" : "error"}
          />
          {history.error !== null ? (
            <BotApiErrorCard
              error={history.error}
              retrying={history.retrying}
              retryDisabled={offline}
              statusLabel={
                offline
                  ? "Waiting for connection"
                  : history.retrying
                    ? "Retrying…"
                    : autoRetryDelayMs !== null
                      ? `Retrying in ${String(Math.round(autoRetryDelayMs / 1000))}s…`
                      : null
              }
              tone="mobile"
              onRetry={() => {
                history.retry()
              }}
            />
          ) : null}
        </Stack>
      </Stack>
    )
  }

  const refreshError = history.error === null || offline ? null : formatBotApiError(history.error).summary

  return (
    <MobileBotChat
      key={history.key}
      bot={bot}
      history={history.loaded.messages}
      listedReplying={listedReplying}
      offline={offline}
      offlineMessage={offlineMessage}
      place={place}
      revalidated={history.revalidated}
      replying={history.loaded.replying}
      subtitle={refreshError === null ? subtitle : `Could not refresh: ${refreshError}`}
      onOpenDrawer={onOpenDrawer}
    />
  )
}

export function MobileBotView({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const online = useNetworkOnline()
  const places = placesStore.use((state) => state.places)
  const shown = shownBotStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const remotes = remotePlaces(places)
  const shownPlace = shown?.place
  const placeSnapshot = places.find((snapshot) => snapshot.place === shownPlace)
  const offlineMessage = offlineBannerMessage(online, shownPlace === undefined ? remotes : placeSnapshot)
  const offline = offlineMessage !== null
  const placeBots = shownPlace === undefined ? undefined : byPlace.get(shownPlace)
  const activeListedBot =
    shown !== null ? (placeBots?.bots.find((listed) => listed.bot.id === shown.bot) ?? null) : null
  const activeBot = activeListedBot?.bot ?? null
  const providers = placeBots?.providers ?? null

  useEffect(() => {
    if (!offline && activeBot !== null && shownPlace !== undefined && providers === null) {
      void loadProviders(shownPlace)
    }
  }, [offline, activeBot, providers, shownPlace])

  if (shown === null || activeBot === null) {
    return (
      <Stack className="mobile-fill" data-screen="mobile-bot-empty">
        <MobileHeader title="Bots" onOpenDrawer={onOpenDrawer} />
        <MobileOfflineBanner message={offlineMessage} />
        <Stack align="center" className="mobile-empty" justify="center">
          <EmptyState description="Select a bot from the drawer to start chatting." icon="smart_toy" title="No bot selected" />
        </Stack>
      </Stack>
    )
  }

  return (
    <LoadedBotPane
      bot={activeBot}
      listedReplying={activeListedBot?.replying ?? false}
      offline={offline}
      offlineMessage={offlineMessage}
      place={shown.place}
      providers={providers}
      onOpenDrawer={onOpenDrawer}
    />
  )
}
