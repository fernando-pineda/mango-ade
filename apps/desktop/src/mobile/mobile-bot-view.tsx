import { useChat } from "@ai-sdk/react"
import { useCallback, useEffect, useMemo, useState } from "react"
import type { FileUIPart } from "ai"

import { useBotBackgroundSync, useBotChatLifecycle, useBotHistory } from "@/bots/background-sync"
import { BotStatusAvatar } from "@/bots/bot-avatar"
import { avatarState, BOT_MESSAGE_SELECTION_CLASS, userMessageText } from "@/bots/chat"
import { ChatEventNotice } from "@/bots/chat-event-notice"
import type { BotUIMessage } from "@/bots/chunks"
import { botSlashCommands } from "@/bots/commands"
import type { Bot, Provider } from "@/bots/ipc"
import { dispatchPreparedBotMessage, UserMessageContent } from "@/bots/user-message-content"
import { AssistantParts } from "@/bots/parts"
import { BotQueuePanel } from "@/bots/queue-panel"
import { ComposioDialog } from "@/bots/composio-dialog"
import { ScreenDialog } from "@/bots/screen-dialog"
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
import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import type { PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"

import { MobileComposer, type ComposerAction } from "./mobile-composer"
import { MobileHeader } from "./mobile-header"


function MobileBotChat({
  place,
  bot,
  history,
  replying,
  revalidated,
  listedReplying,
  subtitle,
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
  history: BotUIMessage[]
  replying: BotUIMessage | null
  revalidated: boolean
  listedReplying: boolean
  subtitle: string
  onOpenDrawer: () => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, setMessages, sendMessage, status, error, stop, resumeStream, clearError } = useChat<BotUIMessage>({
    id: `mobile-${place}-${String(bot.id)}`,
    messages: history,
    transport,
  })
  const { activeReplying, stopTurn } = useBotBackgroundSync({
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
  const [screenOpen, setScreenOpen] = useState(false)
  const [composioOpen, setComposioOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const running = status === "submitted" || status === "streaming"
  const watching = activeReplying !== null && !running && status !== "error"
  const pendingSyncBusy = !revalidated && listedReplying && !running && status !== "error"
  const state = avatarState(status, messages, watching || pendingSyncBusy)
  const busy = running || watching || pendingSyncBusy
  const sendPrepared = useCallback(
    (payload: { text: string; files: FileUIPart[] }) => dispatchPreparedBotMessage(sendMessage, payload),
    [sendMessage],
  )
  const { queue, submitMessage, pauseBeforeStop, pauseQueue, resumeQueue, clearQueue, removeQueuedItem } =
    useBotChatLifecycle({
      place,
      bot: bot.id,
      busy,
      status,
      state,
      revalidated,
      listedReplying,
      sendPrepared,
      clearDraft: () => {},
      onError: setActionError,
    })

  const actions: ComposerAction[] = [
    {
      id: "composio",
      label: "Connect MCPs",
      icon: <BlocksIcon size={14} />,
      onSelect: () => {
        setComposioOpen(true)
      },
    },
    {
      id: "screen",
      label: "View screen",
      icon: <MaximizeIcon size={14} />,
      onSelect: () => {
        setScreenOpen(true)
      },
    },
    {
      id: "edit",
      label: "Edit bot",
      icon: <PencilIcon size={14} />,
      onSelect: () => {
        botEditorStore.set({ place, bot })
      },
    },
    {
      id: "delete",
      label: "Delete bot",
      icon: <Trash2Icon size={14} />,
      destructive: true,
      onSelect: () => {
        botDeletionStore.set({ place, bot })
      },
    },
  ]

  const showEmpty = messages.length === 0 && !watching && actionError === null && error === undefined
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
              <button
                aria-label="Connect MCPs"
                className="flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 text-[12px] font-medium text-white transition-colors active:bg-white/[0.14]"
                data-connect-mcps=""
                type="button"
                onClick={() => {
                  setComposioOpen(true)
                }}
              >
                <BlocksIcon size={14} />
                <span>Connect MCPs</span>
              </button>
            }
            onOpenDrawer={onOpenDrawer}
          />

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
                              <AssistantParts parts={message.parts} streaming={busy && message === messages.at(-1)} />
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
                    {actionError ? (
                      <MessageScrollerItem messageId="mobile-action-error">
                        <p className="text-[13px] break-words text-red-400 select-text" role="alert">
                          {actionError}
                        </p>
                      </MessageScrollerItem>
                    ) : null}
                    {error ? (
                      <MessageScrollerItem messageId="mobile-chat-error">
                        <p className="text-[13px] break-words text-red-400 select-text" role="alert">
                          {error.message}
                        </p>
                      </MessageScrollerItem>
                    ) : null}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            )}
          </div>

      <BotQueuePanel
        queue={queue}
        tone="mobile"
        onClear={clearQueue}
        onPause={pauseQueue}
        onRemoveItem={removeQueuedItem}
        onResume={resumeQueue}
      />

      <MobileComposer
        actions={actions}
        allowSubmitWhileBusy
        busy={busy}
        commands={botCommands}
        initialHistory={initialHistory}
        placeholder={`Message ${bot.spec.name}`}
        status={status}
        onStop={() => {
          if (!busy) return
          pauseBeforeStop()
          stopTurn(setActionError)
        }}
        onSubmit={submitMessage}
      />

          <ScreenDialog bot={bot} open={screenOpen} place={place} onOpenChange={setScreenOpen} />
      <ComposioDialog bot={bot} open={composioOpen} place={place} onOpenChange={setComposioOpen} />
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
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
  listedReplying: boolean
  providers: readonly Provider[] | null
  onOpenDrawer: () => void
}) {
  const version = chatRevisionStore.use((current) => current)
  const history = useBotHistory(place, bot.id, version)
  const provider = providers?.find((candidate) => candidate.id === bot.spec.provider)?.label ?? bot.spec.provider
  const subtitle = bot.spec.model === null ? provider : `${provider} · ${bot.spec.model}`

  if (history === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-black">
        <MobileHeader subtitle={subtitle} title={bot.spec.name} onOpenDrawer={onOpenDrawer} />
        <p className="px-4 py-4 text-white/50">Loading…</p>
      </div>
    )
  }

  if (history.loaded === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-black">
        <MobileHeader subtitle={subtitle} title={bot.spec.name} onOpenDrawer={onOpenDrawer} />
        <p className="px-4 py-4 break-words text-red-400" role="alert">
          {history.error}
        </p>
      </div>
    )
  }

  return (
    <MobileBotChat
      key={history.key}
      bot={bot}
      history={history.loaded.messages}
      listedReplying={listedReplying}
      place={place}
      revalidated={history.revalidated}
      replying={history.loaded.replying}
      subtitle={history.error === null ? subtitle : `Could not refresh: ${history.error}`}
      onOpenDrawer={onOpenDrawer}
    />
  )
}

export function MobileBotView({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const shown = shownBotStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const hostBots = byPlace.get("host")
  const activeListedBot = shown?.place === "host" ? hostBots?.bots.find((listed) => listed.bot.id === shown.bot) ?? null : null
  const activeBot = activeListedBot?.bot ?? null
  const providers = hostBots?.providers ?? null

  useEffect(() => {
    if (activeBot !== null && providers === null) void loadProviders("host")
  }, [activeBot, providers])

  if (activeBot === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-bot-empty">
        <MobileHeader title="Bots" onOpenDrawer={onOpenDrawer} />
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
      place="host"
      providers={providers}
      onOpenDrawer={onOpenDrawer}
    />
  )
}
