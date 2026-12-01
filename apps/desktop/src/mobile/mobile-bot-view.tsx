import { useChat } from "@ai-sdk/react"
import { useEffect, useMemo, useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import { avatarState, userMessageText } from "@/bots/chat"
import { ChatEventNotice } from "@/bots/chat-event-notice"
import { appendReport, historyToUi, type BotUIMessage, type UiHistory } from "@/bots/chunks"
import { botSlashCommands } from "@/bots/commands"
import { formatPromptWithAttachments } from "@/components/ai-elements/prompt-attachments"
import { botHistory, stopBot, type Bot, type Provider } from "@/bots/ipc"
import { AssistantParts } from "@/bots/parts"
import { ComposioDialog } from "@/bots/composio-dialog"
import { ScreenDialog } from "@/bots/screen-dialog"
import {
  botDeletionStore,
  botEditorStore,
  botsStore,
  chatRevisionStore,
  loadProviders,
  shownBotStore,
  subscribeBotReport,
} from "@/bots/store"
import { botTransport } from "@/bots/transport"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller,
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

import { MobileComposer, type ComposerAction } from "./mobile-composer"
import { MobileHeader } from "./mobile-header"

const WATCH_INTERVAL_MS = 1500

type LoadedHistory = { key: string; loaded: UiHistory | null; revision: number; error: string | null }

function useBotHistory(place: PlaceId, bot: number, version: number): LoadedHistory | null {
  const botKey = `${place}-${String(bot)}`
  const key = `${botKey}-${String(version)}`
  const [history, setHistory] = useState<LoadedHistory | null>(null)
  const [tick, setTick] = useState(0)
  const sameBot = history !== null && history.key.startsWith(`${botKey}-`)
  const replying = sameBot && history.loaded?.replying != null

  useEffect(() => {
    let active = true
    botHistory(place, bot).then(
      (stored) => {
        if (active) {
          setHistory({
            key,
            loaded: historyToUi(stored),
            revision: stored.messages.at(-1)?.sentAtMs ?? 0,
            error: null,
          })
        }
      },
      (failure: unknown) => {
        if (!active) return
        setHistory((previous) =>
          previous?.key.startsWith(`${botKey}-`) && previous.loaded !== null
            ? { ...previous, error: String(failure) }
            : { key, loaded: null, revision: 0, error: String(failure) },
        )
      },
    )
    return () => {
      active = false
    }
  }, [place, bot, botKey, key, tick])

  useEffect(() => {
    if (!replying) return
    const timer = setTimeout(() => {
      setTick((count) => count + 1)
    }, WATCH_INTERVAL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [replying, history])

  return sameBot ? history : null
}

function MobileBotChat({
  place,
  bot,
  history,
  replying,
  subtitle,
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
  history: BotUIMessage[]
  replying: BotUIMessage | null
  subtitle: string
  onOpenDrawer: () => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, setMessages, sendMessage, status, error, stop } = useChat<BotUIMessage>({
    id: `mobile-${place}-${String(bot.id)}`,
    messages: history,
    transport,
  })
  useEffect(
    () =>
      subscribeBotReport(place, bot.id, (report) => {
        setMessages((current) => appendReport(current, report))
      }),
    [place, bot.id, setMessages],
  )
  const [screenOpen, setScreenOpen] = useState(false)
  const [composioOpen, setComposioOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const running = status === "submitted" || status === "streaming"
  const watching = replying !== null && !running && status !== "error"
  const state = avatarState(status, messages, watching)
  const busy = running || watching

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
      <MessageScrollerProvider autoScroll>
        <div className="flex min-h-0 flex-1 flex-col bg-black" data-bot-state={state} data-screen="mobile-bot">
          <MobileHeader
            leadingExtra={<BotAvatar avatar={bot.spec.avatar} size={28} state={state} />}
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
                    <BotIcon animate loop size={20} />
                  </EmptyMedia>
                  <EmptyTitle>No messages yet</EmptyTitle>
                  <EmptyDescription>Ask {bot.spec.name} to check on your agents or prompt one.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <MessageScroller>
                <MessageScrollerViewport>
                  <MessageScrollerContent aria-busy={busy} className="gap-5 px-3.5 py-4">
                    {messages.map((message) =>
                      message.role === "user" ? (
                        <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor>
                          <Message align="end">
                            <MessageContent>
                              <Bubble align="end" className="bg-[#1c1c1f] text-[14px] text-white" variant="muted">
                                <BubbleContent className="whitespace-pre-wrap">
                                  {message.parts
                                    .filter((part) => part.type === "text")
                                    .map((part) => part.text)
                                    .join("\n")}
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      ) : message.role === "system" ? (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <ChatEventNotice message={message} tone="mobile" />
                        </MessageScrollerItem>
                      ) : (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <Message>
                            <MessageContent className="gap-3 text-[14px] text-white/95">
                              <AssistantParts parts={message.parts} streaming={busy && message === messages.at(-1)} />
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      ),
                    )}
                    {watching ? (
                      <MessageScrollerItem key={replying.id} messageId={replying.id}>
                        <Message>
                          <MessageContent className="gap-3 text-[14px] text-white/95">
                            <AssistantParts parts={replying.parts} streaming />
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ) : null}
                    {actionError ? (
                      <MessageScrollerItem messageId="mobile-action-error">
                        <p className="text-[13px] break-words text-red-400" role="alert">
                          {actionError}
                        </p>
                      </MessageScrollerItem>
                    ) : null}
                    {error ? (
                      <MessageScrollerItem messageId="mobile-chat-error">
                        <p className="text-[13px] break-words text-red-400" role="alert">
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

      <MobileComposer
        actions={actions}
        busy={busy}
        commands={botCommands}
        initialHistory={initialHistory}
        placeholder={`Message ${bot.spec.name}`}
        status={status}
        onStop={() => {
          setActionError(null)
          void stop()
          stopBot(place, bot.id).catch((failure: unknown) => {
            setActionError(`Could not stop: ${String(failure)}`)
          })
        }}
        onSubmit={async ({ text, files }) => {
          setActionError(null)
          const payload = await formatPromptWithAttachments(text, files)
          if (payload.length === 0) return
          await sendMessage({ text: payload })
        }}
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
  providers,
  onOpenDrawer,
}: {
  place: PlaceId
  bot: Bot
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
      key={`${place}-${String(bot.id)}-${String(history.revision)}`}
      bot={bot}
      history={history.loaded.messages}
      place={place}
      replying={history.loaded.replying}
      subtitle={subtitle}
      onOpenDrawer={onOpenDrawer}
    />
  )
}

export function MobileBotView({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const shown = shownBotStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const hostBots = byPlace.get("host")
  const activeBot = shown?.place === "host" ? hostBots?.bots.find((listed) => listed.bot.id === shown.bot)?.bot ?? null : null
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

  return <LoadedBotPane bot={activeBot} place="host" providers={providers} onOpenDrawer={onOpenDrawer} />
}
