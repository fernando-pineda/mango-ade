import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useChat } from "@ai-sdk/react"
import type { ChatStatus } from "ai"
import { motion, useReducedMotion } from "motion/react"
import type { AvatarState } from "open-bot-avatar"

import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PauseIcon } from "@/components/animate-ui/icons/pause"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller,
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

import { AgentReportCard } from "./agent-report-card"
import { BotAvatar } from "./bot-avatar"
import { appendReport, type BotUIMessage } from "./chunks"
import { DelegateAgentButton } from "./delegate-agent-dialog"
import { DEFAULT_EFFORT, effortChoices, effortLabel } from "./effort"
import { stopBot, type Bot, type Effort } from "./ipc"
import { AssistantParts } from "./parts"
import { subscribeBotReport } from "./store"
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

function userMessageText(message: BotUIMessage): string {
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
  savingEffort: boolean
  subtitle: string
  actions: ReactNode
  onEffortChange: (effort: string | null) => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, setMessages, sendMessage, status, error, stop } = useChat<BotUIMessage>({
    id: `${place}-${String(bot.id)}`,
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
  const [draft, setDraft] = useState("")
  const [stopFailure, setStopFailure] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const shouldReduceMotion = useReducedMotion()
  const running = status === "submitted" || status === "streaming"
  const watching = replying !== null && !running && status !== "error"
  const state = avatarState(status, messages, watching)
  const busy = running || watching
  const canSend = draft.trim().length > 0 && !busy
  const choices = effortChoices(efforts, bot.spec.effort)
  const showEffort = efforts.length > 0 || bot.spec.effort !== null
  const currentEffort = effortLabel(efforts, bot.spec.effort)
  const showEmpty = messages.length === 0 && !watching && stopFailure === null && error === undefined

  function handleStop() {
    if (running) {
      void stop()
      return
    }
    if (!watching) return
    setStopFailure(null)
    stopBot(place, bot.id).catch((failure: unknown) => {
      setStopFailure(`Could not stop the bot: ${String(failure)}`)
    })
  }

  return (
    <TooltipProvider>
      <MessageScrollerProvider autoScroll>
        <div className="flex min-h-0 flex-1 flex-col" data-bot-state={state}>
          <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
            <BotAvatar avatar={bot.spec.avatar} size={40} state={state} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{bot.spec.name}</p>
              <p className="truncate text-[12px] text-muted-foreground">{subtitle}</p>
            </div>
            <DelegateAgentButton
              busy={busy}
              place={place}
              onDelegate={(text) => {
                void sendMessage({ text })
              }}
            />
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
                <MessageScrollerViewport>
                  <MessageScrollerContent aria-busy={busy} className="gap-6 px-4 py-4">
                    {messages.map((message) =>
                      message.role === "user" ? (
                        <MotionMessageScrollerItem
                          key={message.id}
                          animate="animate"
                          initial={shouldReduceMotion ? false : "initial"}
                          messageId={message.id}
                          scrollAnchor
                          variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                        >
                          <Message align="end">
                            <MessageContent>
                              <Bubble align="end" variant="muted">
                                <BubbleContent className="whitespace-pre-wrap">
                                  {userMessageText(message)}
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        </MotionMessageScrollerItem>
                      ) : message.role === "system" ? (
                        <MotionMessageScrollerItem
                          key={message.id}
                          animate="animate"
                          initial={shouldReduceMotion ? false : "initial"}
                          messageId={message.id}
                          variants={MESSAGE_ANIMATIONS["slide-up"].variants}
                        >
                          <AgentReportCard message={message} />
                        </MotionMessageScrollerItem>
                      ) : (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <Message>
                            <MessageContent className="gap-3">
                              <AssistantParts parts={message.parts} streaming={busy && message === messages.at(-1)} />
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      ),
                    )}
                    {watching ? (
                      <MessageScrollerItem key={replying.id} messageId={replying.id}>
                        <Message>
                          <MessageContent className="gap-3">
                            <AssistantParts parts={replying.parts} streaming />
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
          <div className="shrink-0 p-3">
            <form
              ref={formRef}
              className="w-full"
              onSubmit={(event) => {
                event.preventDefault()
                if (!canSend) return
                const trimmed = draft.trim()
                setDraft("")
                void sendMessage({ text: trimmed })
              }}
            >
              <InputGroup>
                <InputGroupTextarea
                  aria-label={`Message ${bot.spec.name}`}
                  className="max-h-48 min-h-14"
                  placeholder={`Message ${bot.spec.name}`}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    if (canSend) formRef.current?.requestSubmit()
                  }}
                />
                <InputGroupAddon align="block-end" className="pt-1">
                  <div className="flex min-w-0 items-center gap-2">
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
                    <span className="truncate text-[11px] text-muted-foreground">Enter to send, Shift+Enter for a new line</span>
                  </div>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        busy ? (
                          <InputGroupButton
                            aria-label="Stop"
                            className="ml-auto"
                            size="icon-sm"
                            type="button"
                            variant="default"
                            onClick={handleStop}
                          />
                        ) : (
                          <InputGroupButton
                            aria-label="Send"
                            className="ml-auto"
                            disabled={!canSend}
                            size="icon-sm"
                            type="submit"
                            variant="default"
                          />
                        )
                      }
                    >
                      {status === "submitted" ? (
                        <LoaderIcon animate loop size={14} />
                      ) : busy ? (
                        <PauseIcon size={14} />
                      ) : (
                        <ArrowUpIcon animateOnHover size={14} />
                      )}
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{busy ? "Stop" : "Send"}</p>
                    </TooltipContent>
                  </Tooltip>
                </InputGroupAddon>
              </InputGroup>
            </form>
          </div>
        </div>
      </MessageScrollerProvider>
    </TooltipProvider>
  )
}
