import { useMemo, useState, type ReactNode } from "react"
import { useChat } from "@ai-sdk/react"
import type { ChatStatus } from "ai"
import { motion, useReducedMotion } from "motion/react"
import type { AvatarState } from "open-bot-avatar"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import { MicIcon } from "@/components/animate-ui/icons/mic"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputQueueButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
  usePromptInputState,
} from "@/components/ai-elements/prompt-input"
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { PlaceId } from "@/lib/ipc"
import { MESSAGE_ANIMATIONS } from "@/lib/message-animations"
import { cn } from "@/lib/utils"

import { BotStatusAvatar } from "./bot-avatar"
import { useBotBackgroundSync, useBotChatLifecycle } from "./background-sync"
import { BotApiErrorCard } from "./error-card"
import { useBotErrorRecovery } from "./error-recovery"
import { UserMessageContent } from "./user-message-content"
import { ChatEventNotice } from "./chat-event-notice"
import type { BotUIMessage } from "./chunks"
import { botSlashCommands } from "./commands"
import { useBotDraft } from "./drafts"
import { DEFAULT_EFFORT, effortChoices, effortLabel } from "./effort"
import type { Bot, Effort } from "./ipc"
import { AssistantParts } from "./parts"
import { BotQueuePanel } from "./queue-panel"
import { ThinkingLevelMenu } from "./thinking-menu"
import { botTransport } from "./transport"

export const BOT_MESSAGE_SELECTION_CLASS =
  "select-text [&_button]:select-none [&_[data-slot=badge]]:select-none [&_[data-slot=chat-event]]:select-none [&_[data-slot=code-block-header]]:select-none [&_[data-slot=trace-collapsible-trigger]]:select-none [&_[data-slot=trace-line]]:select-none"

function ComposerActionSlot({
  busy,
  status,
  onStop,
}: {
  busy: boolean
  status: ChatStatus
  onStop: () => void
}) {
  const { hasContent } = usePromptInputState()
  if (!busy && !hasContent) return null
  return (
    <>
      {busy && hasContent ? (
        <Tooltip>
          <TooltipTrigger render={<PromptInputQueueButton />} />
          <TooltipContent>
            <p>Queue message</p>
          </TooltipContent>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <PromptInputSubmit
              busy={busy}
              sendLabel="Send"
              status={status}
              stopLabel="Stop"
              onStop={onStop}
            />
          }
        />
        <TooltipContent>
          <p>{busy ? "Stop" : "Send"}</p>
        </TooltipContent>
      </Tooltip>
    </>
  )
}

export function avatarState(status: ChatStatus, messages: readonly BotUIMessage[], replying: boolean): AvatarState {
  if (status === "error") return "blocked"
  if (replying && status === "ready") return "working"
  if (status === "submitted") return "thinking"
  if (status === "ready") return "idle"
  const last = messages.at(-1)?.parts.at(-1)
  return last?.type === "reasoning" ? "thinking" : "working"
}

export function userMessageText(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

export function BotChat({
  place,
  bot,
  efforts,
  history,
  replying,
  revalidated = true,
  listedReplying = false,
  savingEffort,
  subtitle,
  actions,
  onEffortChange,
}: {
  place: PlaceId
  bot: Bot
  efforts: readonly Effort[]
  history: BotUIMessage[]
  replying: BotUIMessage | null
  revalidated?: boolean
  listedReplying?: boolean
  savingEffort: boolean
  subtitle: string
  actions: ReactNode
  onEffortChange: (effort: string | null) => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, setMessages, sendMessage, status, error, stop, resumeStream, clearError } = useChat<BotUIMessage>({
    id: `${place}-${String(bot.id)}`,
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
  const { text: draft, clear: clearDraft, updateText, textareaRef, syncSelection } = useBotDraft(place, bot.id)
  const [stopFailure, setStopFailure] = useState<string | null>(null)
  const shouldReduceMotion = useReducedMotion()
  const [initialMessageIds] = useState<ReadonlySet<string>>(() => new Set(history.map((item) => item.id)))
  const running = status === "submitted" || status === "streaming"
  const watching = activeReplying !== null && !running && status !== "error"
  const pendingSyncBusy = !revalidated && listedReplying && !running && status !== "error"
  const state = avatarState(status, messages, watching || pendingSyncBusy)
  const busy = running || watching || pendingSyncBusy
  const { sendPrepared, activeError, retryFailedMessage, dismissError, onRetryAssistantError } =
    useBotErrorRecovery({
      messages,
      error,
      actionError: stopFailure,
      setActionError: setStopFailure,
      sendMessage,
      clearError,
      busy,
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
      sendPrepared,
      clearDraft,
      onError: setStopFailure,
    })
  const choices = effortChoices(efforts, bot.spec.effort)
  const showEffort = efforts.length > 0 || bot.spec.effort !== null
  const currentEffort = effortLabel(efforts, bot.spec.effort)
  const showEmpty = messages.length === 0 && !watching && activeError === null
  const commands = useMemo(() => botSlashCommands(), [])
  const initialHistory = useMemo(
    () =>
      history
        .filter((message) => message.role === "user")
        .map(userMessageText)
        .filter((entry) => entry.trim().length > 0),
    [history],
  )

  function handleStop() {
    if (!busy) return
    pauseBeforeStop()
    stopTurn(setStopFailure)
    textareaRef.current?.focus({ preventScroll: true })
  }

  return (
    <TooltipProvider>
      <MessageScrollerProvider key={`${place}-${String(bot.id)}`} autoScroll>
        <div className="flex min-h-0 flex-1 flex-col" data-bot-state={state}>
          <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
            <BotStatusAvatar avatar={bot.spec.avatar} size={40} state={state} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{bot.spec.name}</p>
              <p className="truncate text-[12px] text-muted-foreground">{subtitle}</p>
            </div>
            {actions}
          </div>
          <div className="min-h-0 flex-1">
            {showEmpty ? (
              <Empty className="h-full">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BotIcon animate loop size={20} />
                  </EmptyMedia>
                  <EmptyTitle>No messages yet</EmptyTitle>
                  <EmptyDescription>
                    Ask {bot.spec.name} to check on your agents, prompt one, or look something up.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <MessageScroller>
                <MessageScrollerAutoEnd />
                <MessageScrollerViewport>
                  <MessageScrollerContent aria-busy={busy} className={cn("gap-6 px-4 py-4", BOT_MESSAGE_SELECTION_CLASS)}>
                    {messages.map((message, index) => {
                      const skipInitialAnimation = Boolean(shouldReduceMotion) || initialMessageIds.has(message.id)
                      const itemKey = `${message.role}-${String(index)}`
                      return message.role === "user" ? (
                        <MessageScrollerItem key={itemKey} messageId={message.id} scrollAnchor>
                          <motion.div
                            animate="animate"
                            initial={skipInitialAnimation ? false : "initial"}
                            variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                          >
                            <Message align="end">
                              <MessageContent>
                                <Bubble align="end" variant="muted">
                                  <BubbleContent className="select-text">
                                    <UserMessageContent message={message} />
                                  </BubbleContent>
                                </Bubble>
                              </MessageContent>
                            </Message>
                          </motion.div>
                        </MessageScrollerItem>
                      ) : message.role === "system" ? (
                        <MessageScrollerItem key={itemKey} messageId={message.id}>
                          <motion.div
                            animate="animate"
                            initial={skipInitialAnimation ? false : "initial"}
                            variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                          >
                            <ChatEventNotice message={message} />
                          </motion.div>
                        </MessageScrollerItem>
                      ) : (
                        <MessageScrollerItem key={itemKey} messageId={message.id}>
                          <Message>
                            <MessageContent className="gap-3 select-text">
                              <AssistantParts
                                parts={message.parts}
                                streaming={busy && message === messages.at(-1)}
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
                          <MessageContent className="gap-3 select-text">
                            <AssistantParts parts={activeReplying.parts} streaming />
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ) : null}
                    {activeError === null ? null : (
                      <MessageScrollerItem messageId="chat-error">
                        <BotApiErrorCard
                          error={activeError}
                          retryDisabled={busy}
                          onDismiss={dismissError}
                          onRetry={retryFailedMessage}
                        />
                      </MessageScrollerItem>
                    )}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            )}
          </div>
          <BotQueuePanel
            queue={queue}
            onClear={clearQueue}
            onPause={pauseQueue}
            onRemoveItem={removeQueuedItem}
            onResume={resumeQueue}
          />
          <div className="shrink-0 px-4 pt-1 pb-4">
            <PromptInput
              allowSubmitWhileBusy
              busy={busy}
              commands={commands}
              initialHistory={initialHistory}
              value={draft}
              variant="pill"
              onSubmit={submitMessage}
              onValueChange={updateText}
            >
              <PromptInputAttachments className="px-4 pt-3 pb-0" />
              <div className="flex items-end gap-1.5 px-2.5 py-2">
                <div className="flex h-9 shrink-0 items-center">
                  <PromptInputAttachButton
                    className="size-9 rounded-full text-muted-foreground hover:bg-white/[0.08] hover:text-foreground"
                    icon={<PlusIcon animateOnHover size={18} />}
                    size="icon"
                  />
                </div>
                <PromptInputBody>
                  <PromptInputTextarea
                    ref={textareaRef}
                    aria-label={`Ask ${bot.spec.name}`}
                    placeholder={`Ask ${bot.spec.name}`}
                    onKeyUp={syncSelection}
                    onMouseUp={syncSelection}
                    onSelect={syncSelection}
                  />
                </PromptInputBody>
                <PromptInputToolbar className="shrink-0">
                  <PromptInputTools className="gap-1">
                    {showEffort ? (
                      <ThinkingLevelMenu
                        choices={choices}
                        currentLabel={currentEffort}
                        disabled={busy || savingEffort}
                        value={bot.spec.effort ?? DEFAULT_EFFORT}
                        onChange={onEffortChange}
                      />
                    ) : null}
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="inline-flex">
                            <Button
                              aria-label="Voice input"
                              className="size-9 rounded-full text-muted-foreground/60"
                              disabled
                              size="icon"
                              type="button"
                              variant="ghost"
                            >
                              <MicIcon size={18} />
                            </Button>
                          </span>
                        }
                      />
                      <TooltipContent>
                        <p>Voice input coming soon</p>
                      </TooltipContent>
                    </Tooltip>
                    <ComposerActionSlot busy={busy} status={status} onStop={handleStop} />
                  </PromptInputTools>
                </PromptInputToolbar>
              </div>
            </PromptInput>
          </div>
        </div>
      </MessageScrollerProvider>
    </TooltipProvider>
  )
}