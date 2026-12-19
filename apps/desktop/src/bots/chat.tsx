import { RiAddLine, RiErrorWarningLine } from "@remixicon/react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { ScrollSurface } from "@/components/application/multi-agent-chat/scroll-surface"
import {
  clearAttachmentCompressionNotices,
  prepareBotMessagePayload,
  publishAttachmentCompressionNotices,
  revokeAttachmentUrl,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputBody,
  PromptInputSubmit,
  PromptInputToolbar,
  PromptInputTools,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input"
import { Spinner } from "@/components/base/spinner/spinner"
import { NoticeCard } from "@/components/notice-card"
import type { PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { subscribeMobileForeground } from "@/mobile/mobile-lifecycle"
import { placesStore } from "@/state/places"

import type { AvatarState } from "./avatar-model"
import { PromptInputMentionField, useAgentSuggestions } from "./agent-mention-input"
import { BotAvatar } from "./bot-avatar"
import { discardStaged, stagedUploads, uploadAttachments, uploadingNotice, type StagedAttachment } from "./attachment-transfer"
import { latestBoundaryIndex, outgoingFrom, persistedId } from "./chat-model"
import { highlightMessage, MessageAnchor, QuoteJumpContext, ReplyPreview, SwipeToReply } from "./chat-bubble"
import { ChatEventNotice } from "./chat-notice"
import { AssistantParts } from "./chat-parts"
import {
  attachChat,
  chatsStore,
  deliverChat,
  dismissChatError,
  editChatMessage,
  EMPTY_CHAT,
  isChatBusy,
  loadChat,
  resumeChat,
  showChatError,
  watchChat,
  type BotChatState,
} from "./chat-store"
import { ComposerAttachmentTiles } from "./composer-attachments"
import { getBotDraft, restoreBotDraftFiles, setBotDraft, setBotDraftFiles, useBotDraft, useBotDraftFiles } from "./drafts"
import { stopBot, type Bot, type MessageDto, type Outgoing } from "./ipc"
import { BotModelMenu } from "./model-menu"
import { getReplyTarget, replyTargetOf, setReplyTarget, startReply, useReplyTarget } from "./reply"
import { botKey, botsStore } from "./store"
import { isUiOptionSelection } from "./ui-option-selection"
import { UserMessage } from "./user-message"
import { followTranscript, registerStickTracker, trackStickToBottom, type StickTracker } from "./stick-to-bottom"
import { VoiceControls, VoiceHalo, VoiceLiveStatus, VoiceModeButton, VoiceReply } from "./voice-mode"
import { useVoiceLine, useVoicePhase } from "./voice-store"

export function chatAvatarState(chat: BotChatState): AvatarState {
  if (!isChatBusy(chat)) return "idle"
  return chat.live === null || chat.live.length === 0 || chat.live.at(-1)?.type === "reasoning" ? "thinking" : "working"
}

export function useBotChat(place: PlaceId, bot: number, replying: boolean): BotChatState {
  const key = botKey(place, bot)
  const chat = chatsStore.use((current) => current.get(key) ?? EMPTY_CHAT)
  const wasReplying = useRef(replying)
  const connected = placesStore.use((state) => isConnected(state.places.find((snapshot) => snapshot.place === place)))
  const listError = botsStore.use((state) => state.get(place)?.error ?? null)
  const reachable = connected && listError === null
  useEffect(() => watchChat(place, bot), [place, bot])
  useEffect(() => {
    void loadChat(place, bot)
  }, [place, bot])
  const wasReachable = useRef(reachable)
  useEffect(() => {
    if (reachable && !wasReachable.current) resumeChat(place, bot)
    wasReachable.current = reachable
  }, [place, bot, reachable])
  useEffect(
    () =>
      subscribeMobileForeground((active) => {
        if (active) resumeChat(place, bot)
      }),
    [place, bot],
  )
  useEffect(() => {
    if (replying && !wasReplying.current) void attachChat(place, bot)
    wasReplying.current = replying
  }, [place, bot, replying])
  return chat
}

export function useChatActions(place: PlaceId, bot: number, decorate?: (outgoing: Outgoing) => Outgoing) {
  return {
    submit: async ({ text, files }: PromptInputMessage) => {
      const reply = getReplyTarget(botKey(place, bot))
      const restore = () => {
        if (getBotDraft(place, bot) === "") setBotDraft(place, bot, text)
        restoreBotDraftFiles(place, bot, files)
        if (reply !== undefined && getReplyTarget(botKey(place, bot)) === undefined) setReplyTarget(botKey(place, bot), reply)
      }
      const prepared = await prepareBotMessagePayload(text, files)
      if ("error" in prepared) {
        showChatError(place, bot, prepared.error)
        restore()
        return
      }
      if (prepared.text === "" && prepared.attachments.length === 0) return
      let staged: StagedAttachment[]
      const uploading = uploadingNotice(prepared.attachments)
      if (uploading !== null) publishAttachmentCompressionNotices([...prepared.notices, uploading], 0)
      try {
        staged = await uploadAttachments(place, bot, prepared.attachments)
      } catch (failure) {
        showChatError(place, bot, `Could not attach: ${String(failure)}`)
        restore()
        return
      } finally {
        if (uploading !== null) {
          if (prepared.notices.length > 0) publishAttachmentCompressionNotices(prepared.notices)
          else clearAttachmentCompressionNotices()
        }
      }
      followTranscript(botKey(place, bot))
      const plain = outgoingFrom(prepared.text, staged)
      const quoted = reply === undefined ? plain : { ...plain, reply }
      const outgoing = decorate === undefined ? quoted : decorate(quoted)
      setReplyTarget(botKey(place, bot), undefined)
      try {
        await deliverChat(place, bot, outgoing)
      } catch {
        await discardStaged(place, bot, stagedUploads(staged))
        restore()
        return
      }
      for (const item of files) revokeAttachmentUrl(item)
    },
    edit: (messageId: number, text: string) => {
      followTranscript(botKey(place, bot))
      editChatMessage(place, bot, messageId, text).catch(() => undefined)
    },
    stop: () => {
      stopBot(place, bot).catch((failure: unknown) => {
        showChatError(place, bot, `Could not stop: ${String(failure)}`)
      })
    },
    setDraft: (next: string) => {
      setBotDraft(place, bot, next)
    },
    setFiles: (next: readonly PromptInputAttachmentFile[]) => {
      setBotDraftFiles(place, bot, next)
    },
  }
}

type MessageEditing = {
  id: number | null
  offline: boolean
  start: (id: number) => void
  cancel: () => void
  save: (id: number, text: string) => void
}

function MessageItem({
  place,
  bot,
  botName,
  message,
  messageKey,
  hasLater,
  editable,
  editing,
}: {
  place: PlaceId
  bot: number
  botName: string
  message: MessageDto
  messageKey: string
  hasLater: boolean
  editable: boolean
  editing: MessageEditing
}) {
  const owner = { place, bot }
  if (message.kind !== undefined || message.role === "system") return <ChatEventNotice message={message} />
  const mine = message.role === "user"
  const target = replyTargetOf(message, mine ? "You" : botName, mine ? undefined : bot)
  const onReply = target === null ? undefined : () => { startReply(botKey(place, bot), target) }
  const id = persistedId(message)
  return (
    <MessageAnchor id={id > 0 ? id : undefined}>
      <SwipeToReply onReply={onReply}>
        {mine ? (
          <UserMessage
            editable={editable && message.side !== true}
            editing={id > 0 && editing.id === id}
            hasLater={hasLater}
            message={message}
            offline={editing.offline}
            owner={owner}
            onCancel={editing.cancel}
            onEdit={() => {
              editing.start(id)
            }}
            onReply={onReply}
            onSave={(text) => {
              editing.save(id, text)
            }}
          />
        ) : (
          <div data-side-reply={message.side === true ? "" : undefined}>
            <AssistantParts
              header={message.side === true ? <p className="text-caption-1-regular text-text-tertiary">Replied while working</p> : undefined}
              live={false}
              messageKey={messageKey}
              owner={owner}
              parts={message.parts}
              sentAtMs={message.sentAtMs}
              onReply={onReply}
            />
          </div>
        )}
      </SwipeToReply>
    </MessageAnchor>
  )
}

const MESSAGE_ESTIMATE_PX = 96
const MESSAGE_GAP_PX = 24
const MESSAGE_OVERSCAN = 6
const TRANSCRIPT_TOP_PADDING_PX = 24
const INITIAL_VIEWPORT_PX = 800

export function useStickToBottom(element: HTMLDivElement | null, content: unknown, key: string) {
  const tracker = useRef<StickTracker | null>(null)
  useLayoutEffect(() => {
    if (element === null) return
    const tracked = trackStickToBottom(element)
    const unregister = registerStickTracker(key, tracked)
    tracker.current = tracked
    return () => {
      unregister()
      tracked.dispose()
      tracker.current = null
    }
  }, [element, key])
  useLayoutEffect(() => {
    tracker.current?.pin()
  }, [element, content])
}

function VirtualMessages({
  place,
  bot,
  botName,
  messages,
  editing,
  trailing,
  scrollElement,
}: {
  place: PlaceId
  bot: number
  botName: string
  messages: readonly MessageDto[]
  editing: MessageEditing
  trailing: boolean
  scrollElement: HTMLDivElement | null
}) {
  const itemKey = useCallback(
    (index: number) => {
      const message = messages[index]
      return message !== undefined && persistedId(message) > 0 ? `${String(persistedId(message))}-${String(message.sentAtMs)}` : `${String(message?.sentAtMs)}-${String(index)}`
    },
    [messages],
  )
  const boundary = latestBoundaryIndex(messages)
  const virtualizer = useVirtualizer({
    count: messages.length,
    estimateSize: () => MESSAGE_ESTIMATE_PX,
    gap: MESSAGE_GAP_PX,
    getItemKey: itemKey,
    getScrollElement: () => scrollElement,
    initialRect: { width: 0, height: INITIAL_VIEWPORT_PX },
    overscan: MESSAGE_OVERSCAN,
    scrollMargin: TRANSCRIPT_TOP_PADDING_PX,
  })
  const jump = useCallback(
    (id: number) => {
      const index = messages.findIndex((message) => persistedId(message) === id)
      if (index < 0) return
      virtualizer.scrollToIndex(index, { align: "center", behavior: "smooth" })
      highlightMessage(id)
    },
    [messages, virtualizer],
  )
  return (
    <QuoteJumpContext value={jump}>
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((virtual) => {
          const message = messages[virtual.index]
          if (message === undefined) return null
          return (
            <div
              key={virtual.key}
              ref={virtualizer.measureElement}
              className="absolute inset-x-0 top-0"
              data-index={virtual.index}
              style={{ transform: `translateY(${String(virtual.start - TRANSCRIPT_TOP_PADDING_PX)}px)` }}
            >
              <MessageItem
                bot={bot}
                botName={botName}
                editable={virtual.index > boundary}
                editing={editing}
                hasLater={trailing || virtual.index < messages.length - 1}
                message={message}
                messageKey={String(virtual.key)}
                place={place}
              />
            </div>
          )
        })}
      </div>
    </QuoteJumpContext>
  )
}

export function ChatTranscript({ place, bot, chat, offline = false }: { place: PlaceId; bot: Bot; chat: BotChatState; offline?: boolean }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const { edit } = useChatActions(place, bot.id)
  const voiceLine = useVoiceLine(place, bot.id, chat.messages)
  const visible = useMemo(() => chat.messages.filter((message) => !isUiOptionSelection(message)), [chat.messages])
  const followed = useMemo(() => (voiceLine === null ? chat : { chat, voiceLine }), [chat, voiceLine])
  useStickToBottom(viewport, followed, botKey(place, bot.id))
  const editing: MessageEditing = {
    id: chat.messages.some((message) => persistedId(message) === editingId) ? editingId : null,
    offline,
    start: setEditingId,
    cancel: () => {
      setEditingId(null)
    },
    save: (id, text) => {
      setEditingId(null)
      edit(id, text)
    },
  }
  const busy = isChatBusy(chat)
  const lastMessage = chat.messages.at(-1)
  const hiddenTail = lastMessage !== undefined && isUiOptionSelection(lastMessage)
  const empty = visible.length === 0 && chat.live === null && chat.error === null && voiceLine === null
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
    <ScrollSurface className="flex-1" contentClassName="px-4" fadeBottom label={`Conversation with ${bot.spec.name}`} scrollRef={setViewport} surface="secondary">
      <div aria-busy={busy} className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-6 py-6 select-text" data-chat="messages">
        {visible.length === 0 ? null : (
          <VirtualMessages
            bot={bot.id}
            botName={bot.spec.name}
            editing={editing}
            messages={visible}
            place={place}
            scrollElement={viewport}
            trailing={chat.live !== null || voiceLine !== null || hiddenTail}
          />
        )}
        {voiceLine === null ? null : <VoiceReply bot={bot.id} place={place} text={voiceLine} />}
        {chat.live === null ? null : chat.live.length === 0 ? (
          <AgentThinking className="px-1" label={`${bot.spec.name} is thinking`} variant="wave" />
        ) : (
          <AssistantParts live messageKey="live" owner={{ place, bot: bot.id }} parts={chat.live} />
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

export function DesktopComposer({ place, bot, chat }: { place: PlaceId; bot: Bot; chat: BotChatState }) {
  const draft = useBotDraft(place, bot.id)
  const draftFiles = useBotDraftFiles(place, bot.id)
  const { submit, stop, setDraft, setFiles } = useChatActions(place, bot.id)
  const busy = isChatBusy(chat)
  const mentions = useAgentSuggestions(place, bot.id)
  const reply = useReplyTarget(botKey(place, bot.id))
  const voice = useVoicePhase(place, bot.id)
  const talking = voice === "connecting" || voice === "live"
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-4" data-chat-composer="">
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
      <VoiceHalo bot={bot.id} place={place} radius={28}>
        <PromptInput
          allowSubmitWhileBusy
          busy={busy}
          className="bg-transparent"
          files={draftFiles}
          value={draft}
          variant="pill"
          onFilesChange={setFiles}
          onSubmit={submit}
          onValueChange={setDraft}
        >
          <ComposerAttachmentTiles className="px-4 pt-3 pb-0" />
          <PromptInputBody>
            {voice === null ? (
              <PromptInputMentionField
                ariaLabel={`Ask ${bot.spec.name}`}
                className="px-5 pt-4 pb-2"
                place={place}
                placeholder={`Ask ${bot.spec.name}`}
                suggestions={mentions}
              />
            ) : (
              <VoiceLiveStatus agent={bot.spec.name} bot={bot.id} place={place} />
            )}
          </PromptInputBody>
          <PromptInputToolbar className="px-3 pt-0.5 pb-3">
            <PromptInputTools className="gap-1">
              {talking ? null : (
                <PromptInputAttachButton
                  className="size-9 rounded-full text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"
                  icon={<RiAddLine size={18} />}
                  size="small"
                />
              )}
            </PromptInputTools>
            <PromptInputTools className="shrink-0 gap-1">
              <BotModelMenu bot={bot.id} busy={busy} place={place} provider={bot.spec.provider} />
              {talking ? (
                <VoiceControls agent={bot.spec.name} bot={bot.id} className="size-9" place={place} />
              ) : (
                <VoiceModeButton agent={bot.spec.name} bot={bot.id} className="size-9" place={place} />
              )}
              {talking ? null : (
                <PromptInputSubmit
                  busy={busy}
                  sendLabel="Send message"
                  status={chat.status === "sending" ? "submitted" : busy ? "streaming" : "ready"}
                  stopLabel="Stop response"
                  onStop={stop}
                />
              )}
            </PromptInputTools>
          </PromptInputToolbar>
        </PromptInput>
      </VoiceHalo>
    </div>
  )
}
