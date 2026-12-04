import { useChat } from "@ai-sdk/react"
import { useEffect, useMemo, useState } from "react"

import { useBotBackgroundSync, useBotChatLifecycle, useBotHistory, useNetworkOnline } from "@/bots/background-sync"
import { BotStatusAvatar } from "@/bots/bot-avatar"
import { avatarState, BOT_MESSAGE_SELECTION_CLASS, userMessageText } from "@/bots/chat"
import { ChatEventNotice } from "@/bots/chat-event-notice"
import type { BotUIMessage } from "@/bots/chunks"
import { botSlashCommands } from "@/bots/commands"
import { useBotDraft } from "@/bots/drafts"
import { refreshBot, type Bot, type Provider } from "@/bots/ipc"
import { BotApiErrorCard } from "@/bots/error-card"
import { COLD_LOAD_RETRY_DELAYS_MS, formatBotApiError } from "@/bots/error-format"
import { useBotErrorRecovery } from "@/bots/error-recovery"
import { UserMessageContent } from "@/bots/user-message-content"
import { AssistantParts } from "@/bots/parts"
import { BotQueuePanel } from "@/bots/queue-panel"
import { callStore, isVoiceConfigured, startCallWithBot, voiceSettingsCacheStore } from "@/bots/calls-store"
import { BotHeaderMenu } from "@/bots/header-menu"
import { PhoneIcon } from "@/bots/call-icons"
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
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerAutoEnd,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { TooltipProvider } from "@/components/ui/tooltip"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import type { PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { placesStore } from "@/state/places"
import { settingsSectionStore, viewStore } from "@/state/view"

import { MobileComposer } from "./mobile-composer"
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
  const { text: draft, clear: clearDraft, updateText } = useBotDraft(place, bot.id)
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
  const botCommands = useMemo(() => botSlashCommands(), [])
  const initialHistory = useMemo(
    () =>
      history
        .filter((message) => message.role === "user")
        .map(userMessageText)
        .filter((entry) => entry.trim().length > 0),
    [history],
  )

  return (
    <TooltipProvider>
      <MessageScrollerProvider key={`${place}-${String(bot.id)}`} autoScroll>
        <div className="flex min-h-0 flex-1 flex-col bg-black" data-bot-state={state} data-screen="mobile-bot">
          <MobileHeader
            leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={state} stillWhenIdle />}
            subtitle={subtitle}
            title={bot.spec.name}
            trailing={
              <div className="flex items-center gap-1">
                <Button
                  aria-label={voiceReady ? "Call bot" : "Set up voice calls"}
                  className="size-8 text-white/75 hover:bg-white/[0.08] hover:text-white"
                  data-bot-action="call-bot"
                  disabled={voiceReady ? offline || callBusy : false}
                  size="icon-sm"
                  title={voiceReady ? "Call bot" : "Set up voice calls"}
                  type="button"
                  variant="ghost"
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
                >
                  <PhoneIcon size={16} />
                </Button>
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
                onRefreshSession={() => {
                  setActionError(null)
                  void refreshBot(place, bot.id).catch((failure: unknown) => {
                    setActionError(String(failure))
                  })
                }}
              />
              </div>
            }
            onOpenDrawer={onOpenDrawer}
          />

          <MobileOfflineBanner message={offlineMessage} />

          <div className="min-h-0 flex-1 bg-black">
            {showEmpty ? (
              <Empty className="h-full">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BotIcon animate size={20} />
                  </EmptyMedia>
                  <EmptyTitle>No messages yet</EmptyTitle>
                  <EmptyDescription>Ask {bot.spec.name} to check on your agents or prompt one.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <MessageScroller>
                <MessageScrollerAutoEnd />
                <MessageScrollerViewport>
                  <MessageScrollerContent aria-busy={busy} className={cn("gap-5 px-3.5 py-4", BOT_MESSAGE_SELECTION_CLASS)}>
                    {messages.map((message, index) => {
                      const itemKey = `${message.role}-${String(index)}`
                      return message.role === "user" ? (
                        <MessageScrollerItem key={itemKey} messageId={message.id} scrollAnchor>
                          <Message align="end">
                            <MessageContent>
                              <Bubble align="end" className="bg-[#1c1c1f] text-[14px] text-white" variant="muted">
                                <BubbleContent className="select-text">
                                  <UserMessageContent message={message} tone="mobile" />
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      ) : message.role === "system" ? (
                        <MessageScrollerItem key={itemKey} messageId={message.id}>
                          <ChatEventNotice message={message} tone="mobile" />
                        </MessageScrollerItem>
                      ) : (
                        <MessageScrollerItem key={itemKey} messageId={message.id}>
                          <Message>
                            <MessageContent className="gap-3 text-[14px] text-white/95 select-text">
                              <AssistantParts
                                parts={message.parts}
                                streaming={busy && message === messages.at(-1)}
                                tone="mobile"
                                onRetryError={message === messages.at(-1) ? onRetryAssistantError : undefined}
                              />
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      )
                    })}
                    {watching ? (
                      <MessageScrollerItem key={activeReplying.id} messageId={activeReplying.id}>
                        <Message>
                          <MessageContent className="gap-3 text-[14px] text-white/95 select-text">
                            <AssistantParts parts={activeReplying.parts} streaming />
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ) : null}
                    {activeError !== null ? (
                      <MessageScrollerItem messageId="mobile-chat-error">
                        <BotApiErrorCard
                          error={activeError}
                          retryDisabled={offline || busy}
                          tone="mobile"
                          onDismiss={dismissError}
                          onRetry={retryFailedMessage}
                        />
                      </MessageScrollerItem>
                    ) : null}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            )}
          </div>

      {offline && queue.items.length > 0 ? (
        <div
          className="flex shrink-0 items-center gap-1.5 border-t border-amber-500/20 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-200"
          data-mobile-offline-queue-notice=""
          role="status"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-amber-400" />
          <span>Pending offline — will send automatically when reconnected</span>
        </div>
      ) : null}

      <BotQueuePanel
        queue={queue}
        tone="mobile"
        onClear={clearQueue}
        onPause={pauseQueue}
        onRemoveItem={removeQueuedItem}
        onResume={resumeQueue}
      />

      <MobileComposer
        allowSubmitWhileBusy
        busy={busy}
        commands={botCommands}
        initialHistory={initialHistory}
        placeholder={offline ? `Queue message for ${bot.spec.name} (offline)` : `Message ${bot.spec.name}`}
        status={status}
        stopDisabled={offline}
        value={draft}
        onStop={() => {
          if (!busy || offline) return
          pauseBeforeStop()
          stopTurn(setActionError)
        }}
        onSubmit={submitMessage}
        onValueChange={updateText}
      />

          <ScreenDialog bot={bot} open={screenOpen} place={place} onOpenChange={setScreenOpen} />
          <ComposioDialog bot={bot} open={composioOpen} place={place} onOpenChange={setComposioOpen} />
          <TasksDialog bot={bot} open={tasksOpen} place={place} onOpenChange={setTasksOpen} />
        </div>
      </MessageScrollerProvider>
    </TooltipProvider>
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
      <div className="flex min-h-0 flex-1 flex-col bg-black" data-bot-state="thinking" data-screen="mobile-bot">
        <MobileHeader
          leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state="thinking" />}
          subtitle={subtitle}
          title={bot.spec.name}
          onOpenDrawer={onOpenDrawer}
        />
        <MobileOfflineBanner message={offlineMessage} />
        <p className="px-4 py-4 text-white/50">
          {offline ? "Offline — waiting to load chat history…" : "Loading…"}
        </p>
      </div>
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
      <div className="flex min-h-0 flex-1 flex-col bg-black" data-bot-state={shellState} data-screen="mobile-bot">
        <MobileHeader
          leadingExtra={<BotStatusAvatar avatar={bot.spec.avatar} size={28} state={shellState} />}
          subtitle={subtitle}
          title={bot.spec.name}
          onOpenDrawer={onOpenDrawer}
        />
        <MobileOfflineBanner message={offlineMessage} />
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 px-4 py-6">
          <div
            className="flex items-center gap-2 text-[12px] text-white/65"
            data-mobile-connection-status=""
            role="status"
          >
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                offline || history.retrying || autoRetryDelayMs !== null ? "bg-amber-400" : "bg-red-400",
              )}
            />
            <span>{connectionStatusText}</span>
          </div>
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
        </div>
      </div>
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
      <div className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-bot-empty">
        <MobileHeader title="Bots" onOpenDrawer={onOpenDrawer} />
        <MobileOfflineBanner message={offlineMessage} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-white/50">
          <BotIcon size={28} />
          <p className="text-[14px]">Select a bot from the drawer to start chatting.</p>
        </div>
      </div>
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
