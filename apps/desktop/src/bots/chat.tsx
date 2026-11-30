import { useMemo, useState, type ReactNode } from "react"
import { useChat } from "@ai-sdk/react"
import type { ChatStatus, UIMessage } from "ai"
import type { AvatarState } from "open-bot-avatar"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "@/components/ai-elements/conversation"
import { Message, MessageContent } from "@/components/ai-elements/message"
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from "@/components/ai-elements/prompt-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { PlaceId } from "@/lib/ipc"

import { BotAvatar } from "./bot-avatar"
import { DEFAULT_EFFORT, effortChoices, effortLabel } from "./effort"
import { stopBot, type Bot, type Effort } from "./ipc"
import { PartView } from "./parts"
import { botTransport } from "./transport"

export function avatarState(status: ChatStatus, messages: readonly UIMessage[], replying: boolean): AvatarState {
  if (status === "error") return "blocked"
  if (replying && status === "ready") return "working"
  if (status === "submitted") return "thinking"
  if (status === "ready") return "idle"
  const last = messages.at(-1)?.parts.at(-1)
  return last?.type === "reasoning" ? "thinking" : "working"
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
  history: UIMessage[]
  replying: UIMessage | null
  savingEffort: boolean
  subtitle: string
  actions: ReactNode
  onEffortChange: (effort: string | null) => void
}) {
  const transport = useMemo(() => botTransport(place, bot.id), [place, bot.id])
  const { messages, sendMessage, status, error, stop } = useChat({
    id: `${place}-${String(bot.id)}`,
    messages: history,
    transport,
  })
  const [stopFailure, setStopFailure] = useState<string | null>(null)
  const running = status === "submitted" || status === "streaming"
  const watching = replying !== null && !running && status !== "error"
  const state = avatarState(status, messages, watching)
  const busy = running || watching
  const choices = effortChoices(efforts, bot.spec.effort)
  const showEffort = efforts.length > 0 || bot.spec.effort !== null
  const currentEffort = effortLabel(efforts, bot.spec.effort)

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bot-state={state}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
        <BotAvatar avatar={bot.spec.avatar} size={40} state={state} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{bot.spec.name}</p>
          <p className="truncate text-[12px] text-muted-foreground">{subtitle}</p>
        </div>
        {actions}
      </div>
      <Conversation>
        <ConversationContent>
          {messages.length === 0 ? (
            <ConversationEmptyState
              description={`Ask ${bot.spec.name} to check on your agents, prompt one, or look something up.`}
              icon={<BotIcon animate loop size={28} />}
              title="No messages yet"
            />
          ) : (
            messages.map((message) => (
              <Message key={message.id} from={message.role}>
                <MessageContent>
                  {message.parts.map((part, index) => (
                    <PartView key={`${message.id}-${String(index)}`} part={part} role={message.role} />
                  ))}
                </MessageContent>
              </Message>
            ))
          )}
          {watching ? (
            <Message from="assistant">
              <MessageContent>
                {replying.parts.map((part, index) => (
                  <PartView key={`replying-${String(index)}`} part={part} role="assistant" />
                ))}
              </MessageContent>
            </Message>
          ) : null}
          {stopFailure === null ? null : (
            <p className="text-sm break-words text-destructive" role="alert">
              {stopFailure}
            </p>
          )}
          {error === undefined ? null : (
            <p className="text-sm break-words text-destructive" role="alert">
              {error.message}
            </p>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      <div className="shrink-0 p-3">
        <PromptInput
          onSubmit={(text, event) => {
            if (text.trim() === "" || busy) return
            void sendMessage({ text })
            event.currentTarget.reset()
          }}
        >
          <PromptInputTextarea placeholder={`Message ${bot.spec.name}`} />
          <PromptInputFooter>
            <div className="flex items-center gap-2">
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
              <span className="text-[11px] text-muted-foreground">Enter to send, Shift+Enter for a new line</span>
            </div>
            <PromptInputSubmit
              status={watching ? "streaming" : status}
              onClick={
                running
                  ? () => {
                      void stop()
                    }
                  : watching
                    ? () => {
                        setStopFailure(null)
                        stopBot(place, bot.id).catch((failure: unknown) => {
                          setStopFailure(`Could not stop the bot: ${String(failure)}`)
                        })
                      }
                    : undefined
              }
            />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  )
}
