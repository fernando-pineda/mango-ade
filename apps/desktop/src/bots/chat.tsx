import { useCallback, useMemo, useState, type ReactNode } from "react"
import { useChat } from "@ai-sdk/react"
import type { ChatStatus, FileUIPart } from "ai"
import { motion, useReducedMotion } from "motion/react"
import type { AvatarState } from "open-bot-avatar"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputQueueButton,
  PromptInputSlashButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { PlaceId } from "@/lib/ipc"
import { MESSAGE_ANIMATIONS } from "@/lib/message-animations"

import { BotStatusAvatar } from "./bot-avatar"
import { useBotBackgroundSync, useBotChatLifecycle } from "./background-sync"
import { dispatchPreparedBotMessage, UserMessageContent } from "./user-message-content"
import { ChatEventNotice } from "./chat-event-notice"
import type { BotUIMessage } from "./chunks"
import { botSlashCommands } from "./commands"
import { useBotDraft } from "./drafts"
import { DEFAULT_EFFORT, effortChoices, effortLabel } from "./effort"
import type { Bot, Effort } from "./ipc"
import { AssistantParts } from "./parts"
import { BotQueuePanel } from "./queue-panel"
import { botTransport } from "./transport"

const MotionMessageScrollerItem = motion.create(MessageScrollerItem)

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
    revalidatedHistory: history,
    revalidatedReplying: replying,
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
      clearDraft,
      onError: setStopFailure,
    })
  const choices = effortChoices(efforts, bot.spec.effort)
  const showEffort = efforts.length > 0 || bot.spec.effort !== null
  const currentEffort = effortLabel(efforts, bot.spec.effort)
  const showEmpty = messages.length === 0 && !watching && stopFailure === null && error === undefined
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
  }

  return (
    <TooltipProvider>
      <MessageScrollerProvider autoScroll>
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
                  <MessageScrollerContent aria-busy={busy} className="gap-6 px-4 py-4">
                    {messages.map((message) => {
                      const skipInitialAnimation = Boolean(shouldReduceMotion) || initialMessageIds.has(message.id)
                      return message.role === "user" ? (
                        <MotionMessageScrollerItem
                          key={message.id}
                          animate="animate"
                          initial={skipInitialAnimation ? false : "initial"}
                          messageId={message.id}
                          scrollAnchor
                          variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                        >
                          <Message align="end">
                            <MessageContent>
                              <Bubble align="end" variant="muted">
                                <BubbleContent>
                                  <UserMessageContent message={message} />
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        </MotionMessageScrollerItem>
                      ) : message.role === "system" ? (
                        <MotionMessageScrollerItem
                          key={message.id}
                          animate="animate"
                          initial={skipInitialAnimation ? false : "initial"}
                          messageId={message.id}
                          variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                        >
                          <ChatEventNotice message={message} />
                        </MotionMessageScrollerItem>
                      ) : (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <Message>
                            <MessageContent className="gap-3">
                              <AssistantParts parts={message.parts} streaming={busy && message === messages.at(-1)} />
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      )
                    })}
                    {watching ? (
                      <MessageScrollerItem key={activeReplying.id} messageId={activeReplying.id}>
                        <Message>
                          <MessageContent className="gap-3">
                            <AssistantParts parts={activeReplying.parts} streaming />
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ) : null}
                    {stopFailure === null ? null : (
                      <MessageScrollerItem messageId="stop-failure">
                        <p className="text-sm break-words text-destructive" role="alert">
                          {stopFailure}
                        </p>
                      </MessageScrollerItem>
                    )}
                    {error === undefined ? null : (
                      <MessageScrollerItem messageId="chat-error">
                        <p className="text-sm break-words text-destructive" role="alert">
                          {error.message}
                        </p>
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
          <div className="shrink-0 p-3">
            <PromptInput
              allowSubmitWhileBusy
              busy={busy}
              commands={commands}
              initialHistory={initialHistory}
              value={draft}
              onSubmit={submitMessage}
              onValueChange={updateText}
            >
              <PromptInputBody>
                <PromptInputAttachments />
                <PromptInputTextarea
                  ref={textareaRef}
                  aria-label={`Message ${bot.spec.name}`}
                  placeholder={`Message ${bot.spec.name} (type / for commands)`}
                  onKeyUp={syncSelection}
                  onMouseUp={syncSelection}
                  onSelect={syncSelection}
                />
              </PromptInputBody>
              <PromptInputToolbar>
                <PromptInputTools>
                  <PromptInputAttachButton />
                  <PromptInputSlashButton />
                  {showEffort ? (
                    <Select
                      disabled={busy || savingEffort}
                      value={bot.spec.effort ?? DEFAULT_EFFORT}
                      onValueChange={(next) => {
                        if (typeof next !== "string") return
                        onEffortChange(next === DEFAULT_EFFORT ? null : next)
                      }}
                    >
                      <SelectTrigger aria-label="Effort" className="h-7 w-auto gap-1.5 rounded-md px-2 text-xs">
                        <SelectValue>{currentEffort === null ? "Effort: Default" : `Effort: ${currentEffort}`}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {choices.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
                    {busy ? "Enter to queue · Shift+Enter newline · ↑/↓ history" : "Enter to send · Shift+Enter newline · ↑/↓ history"}
                  </span>
                </PromptInputTools>
                <div className="flex shrink-0 items-center gap-1.5">
                  <PromptInputQueueButton />
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <PromptInputSubmit
                          busy={busy}
                          sendLabel="Send"
                          status={status}
                          stopLabel="Stop"
                          onStop={handleStop}
                        />
                      }
                    />
                    <TooltipContent>
                      <p>{busy ? "Stop" : "Send"}</p>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </PromptInputToolbar>
            </PromptInput>
          </div>
        </div>
      </MessageScrollerProvider>
    </TooltipProvider>
  )
}