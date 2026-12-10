import { RiAddLine, RiCloseLine, RiErrorWarningLine, RiSteering2Line, RiTimeLine } from "@remixicon/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { ScrollSurface } from "@/components/application/multi-agent-chat/scroll-surface"
import { prepareBotMessagePayload } from "@/components/ai-elements/prompt-attachments"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputQueueButton,
  PromptInputSteerButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/base/buttons/button"
import { Spinner } from "@/components/base/spinner/spinner"
import { NoticeCard } from "@/components/notice-card"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import type { AvatarState } from "./avatar-model"
import { BotAvatar } from "./bot-avatar"
import { outgoingFrom } from "./chat-model"
import { ChatEventNotice } from "./chat-notice"
import { AssistantParts, UserParts } from "./chat-parts"
import {
  attachChat,
  chatsStore,
  dismissChatError,
  EMPTY_CHAT,
  isChatBusy,
  loadChat,
  queueChat,
  queuesNext,
  sendChat,
  showChatError,
  steerQueuedChat,
  unqueueChat,
  type BotChatState,
} from "./chat-store"
import { getBotDraft, setBotDraft, useBotDraft } from "./drafts"
import { stopBot, type Bot, type MessageDto, type QueuedDto } from "./ipc"
import { BotModelMenu } from "./model-menu"
import { botKey } from "./store"

const STICK_DISTANCE_PX = 96

export function chatAvatarState(chat: BotChatState): AvatarState {
  if (!isChatBusy(chat)) return "idle"
  return chat.live === null || chat.live.length === 0 || chat.live.at(-1)?.type === "reasoning" ? "thinking" : "working"
}

export function useBotChat(place: PlaceId, bot: number, replying: boolean): BotChatState {
  const key = botKey(place, bot)
  const chat = chatsStore.use((current) => current.get(key) ?? EMPTY_CHAT)
  const wasReplying = useRef(replying)
  useEffect(() => {
    void loadChat(place, bot)
  }, [place, bot])
  useEffect(() => {
    if (replying && !wasReplying.current) void attachChat(place, bot)
    wasReplying.current = replying
  }, [place, bot, replying])
  return chat
}

export function useChatActions(place: PlaceId, bot: number) {
  return {
    submit: async ({ text, files, intent }: PromptInputMessage) => {
      const prepared = await prepareBotMessagePayload(text, files)
      if ("error" in prepared) {
        showChatError(place, bot, prepared.error)
        return
      }
      if (prepared.text === "" && prepared.files.length === 0) return
      const draft = getBotDraft(place, bot)
      setBotDraft(place, bot, "")
      const outgoing = outgoingFrom(prepared.text, prepared.files)
      try {
        if (intent === "steer") await queueChat(place, bot, outgoing, true)
        else if (intent === "queue" || queuesNext(place, bot)) await queueChat(place, bot, outgoing, false)
        else await sendChat(place, bot, outgoing)
      } catch {
        setBotDraft(place, bot, draft)
      }
    },
    unqueue: (id: number) => {
      void unqueueChat(place, bot, id)
    },
    steerQueued: (id: number) => {
      void steerQueuedChat(place, bot, id)
    },
    stop: () => {
      stopBot(place, bot).catch((failure: unknown) => {
        showChatError(place, bot, `Could not stop: ${String(failure)}`)
      })
    },
    setDraft: (next: string) => {
      setBotDraft(place, bot, next)
    },
  }
}

function MessageItem({ place, bot, message }: { place: PlaceId; bot: number; message: MessageDto }) {
  const owner = { place, bot }
  if (message.kind !== undefined || message.role === "system") return <ChatEventNotice message={message} />
  if (message.role === "user") return <UserParts owner={owner} parts={message.parts} />
  return <AssistantParts live={false} owner={owner} parts={message.parts} />
}

function useStickToBottom(content: unknown) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const stick = useRef(true)
  useEffect(() => {
    const content = element?.firstElementChild
    if (element == null || content == null) return
    const onScroll = () => {
      stick.current = element.scrollHeight - element.clientHeight - element.scrollTop < STICK_DISTANCE_PX
    }
    const resize = new ResizeObserver(() => {
      if (stick.current) element.scrollTo({ top: element.scrollHeight })
    })
    resize.observe(content)
    element.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      resize.disconnect()
      element.removeEventListener("scroll", onScroll)
    }
  }, [element])
  useLayoutEffect(() => {
    if (element !== null && stick.current) element.scrollTo({ top: element.scrollHeight })
  }, [element, content])
  return setElement
}

export function ChatTranscript({ place, bot, chat }: { place: PlaceId; bot: Bot; chat: BotChatState }) {
  const viewport = useStickToBottom(chat)
  const busy = isChatBusy(chat)
  const empty = chat.messages.length === 0 && chat.live === null && chat.error === null
  if (chat.status === "loading" && chat.messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center" data-chat="loading">
        <Spinner aria-label="Loading the conversation" size="sm" />
      </div>
    )
  }
  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-chat="empty">
        <BotAvatar avatar={bot.spec.avatar} size={56} />
        <div className="flex max-w-sm flex-col gap-1">
          <p className="text-title-3-medium text-text-primary">Say hi to {bot.spec.name}</p>
          <p className="text-body-regular text-text-secondary">Ask it to start workers, check on them, or look something up.</p>
        </div>
      </div>
    )
  }
  return (
    <ScrollSurface className="flex-1" contentClassName="px-4" fadeBottom label={`Conversation with ${bot.spec.name}`} scrollRef={viewport} surface="secondary">
      <div aria-busy={busy} className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-6 select-text" data-chat="messages">
        {chat.messages.map((message, index) => (
          <MessageItem key={`${String(message.sentAtMs)}-${String(index)}`} bot={bot.id} message={message} place={place} />
        ))}
        {chat.live === null ? null : chat.live.length === 0 ? (
          <AgentThinking className="px-1" label={`${bot.spec.name} is thinking`} variant="wave" />
        ) : (
          <AssistantParts live owner={{ place, bot: bot.id }} parts={chat.live} />
        )}
        {chat.error === null ? null : (
          <NoticeCard
            className="shadow-card"
            data-chat-error=""
            description={chat.error}
            dismissLabel="Dismiss"
            icon={RiErrorWarningLine}
            title="Something went wrong"
            tone="error"
            onDismiss={() => {
              dismissChatError(place, bot.id)
            }}
          />
        )}
      </div>
    </ScrollSurface>
  )
}

function queuedLabel(item: QueuedDto): string {
  const attachments = item.attachments.length === 1 ? "1 attachment" : `${String(item.attachments.length)} attachments`
  if (item.attachments.length === 0) return item.text
  return item.text === "" ? attachments : `${item.text} · ${attachments}`
}

export function QueuedMessages({
  queue,
  replying,
  className,
  onSteer,
  onRemove,
}: {
  queue: readonly QueuedDto[]
  replying: boolean
  className?: string
  onSteer: (id: number) => void
  onRemove: (id: number) => void
}) {
  if (queue.length === 0) return null
  return (
    <div
      aria-label="Queued messages"
      className={cx("flex flex-col gap-0.5 rounded-2xl border border-separator-border bg-background-primary-default p-1.5 shadow-xs", className)}
      data-chat-queue=""
      role="list"
    >
      <p className="px-2 pt-0.5 pb-1 text-caption-1-medium text-text-tertiary">
        {queue.length === 1 ? "1 message queued" : `${String(queue.length)} messages queued`} ·{" "}
        {replying ? "sends when the reply finishes" : "paused, Steer sends one now"}
      </p>
      {queue.map((item) => (
        <div key={item.id} className="flex min-w-0 items-center gap-2 rounded-xl py-0.5 pr-0.5 pl-2" data-queued-message={item.id} role="listitem">
          <RiTimeLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
          <p className="min-w-0 flex-1 truncate text-body-2-medium text-text-primary">{queuedLabel(item)}</p>
          <Button
            data-queued-steer=""
            leadingIcon={RiSteering2Line}
            size="xs"
            title="Stop the current reply and send this now"
            variant="quiet"
            onClick={() => {
              onSteer(item.id)
            }}
          >
            Steer
          </Button>
          <Button
            iconOnly
            aria-label="Remove queued message"
            data-queued-remove=""
            leadingIcon={RiCloseLine}
            size="xs"
            variant="quiet"
            onClick={() => {
              onRemove(item.id)
            }}
          />
        </div>
      ))}
    </div>
  )
}

export function DesktopComposer({ place, bot, chat }: { place: PlaceId; bot: Bot; chat: BotChatState }) {
  const draft = useBotDraft(place, bot.id)
  const { submit, stop, setDraft, unqueue, steerQueued } = useChatActions(place, bot.id)
  const busy = isChatBusy(chat)
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-4" data-chat-composer="">
      <QueuedMessages className="mb-2" queue={chat.queue} replying={busy} onRemove={unqueue} onSteer={steerQueued} />
      <PromptInput allowSubmitWhileBusy busy={busy} value={draft} variant="pill" onSubmit={submit} onValueChange={setDraft}>
        <PromptInputAttachments className="px-4 pt-3 pb-0" />
        <div className="flex items-end gap-1.5 px-2.5 py-2">
          <div className="flex h-9 shrink-0 items-center">
            <PromptInputAttachButton
              className="size-9 rounded-full text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"
              icon={<RiAddLine size={18} />}
              size="small"
            />
          </div>
          <PromptInputBody>
            <PromptInputTextarea aria-label={`Ask ${bot.spec.name}`} placeholder={`Ask ${bot.spec.name}`} />
          </PromptInputBody>
          <PromptInputToolbar className="shrink-0">
            <PromptInputTools className="gap-1">
              <BotModelMenu bot={bot.id} busy={busy} place={place} provider={bot.spec.provider} />
              <PromptInputSteerButton />
              <PromptInputQueueButton />
              <PromptInputSubmit
                busy={busy}
                sendLabel="Send message"
                status={chat.status === "sending" ? "submitted" : busy ? "streaming" : "ready"}
                stopLabel="Stop response"
                onStop={stop}
              />
            </PromptInputTools>
          </PromptInputToolbar>
        </div>
      </PromptInput>
    </div>
  )
}
