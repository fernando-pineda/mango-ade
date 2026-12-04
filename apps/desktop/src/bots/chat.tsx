import { useMemo, useState, type ReactNode } from "react"
import { useChat } from "@ai-sdk/react"
import type { ChatStatus } from "ai"
import type { AvatarState } from "open-bot-avatar"
import { ChatHeader, ChatMessage, ChatThread, Composer, EmptyState, IconButton, Stack, Text } from "rift-ds"

import type { PlaceId } from "@/lib/ipc"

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
import { useBotComposer } from "./use-composer"

export const BOT_MESSAGE_SELECTION_CLASS =
  "select-text [&_button]:select-none [&_.ds-badge]:select-none [&_[data-slot=chat-event]]:select-none [&_.ds-code-block__header]:select-none"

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

  const composer = useBotComposer({
    value: draft,
    onValueChange: updateText,
    onSubmit: submitMessage,
    initialHistory,
    commands,
    textareaRef,
  })
  const queueing = busy && composer.hasContent

  function handleStop() {
    if (!busy) return
    pauseBeforeStop()
    stopTurn(setStopFailure)
    textareaRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bot-state={state}>
      <ChatHeader
        actions={actions}
        title={
          <Stack align="center" direction="row" gap="300">
            <BotStatusAvatar avatar={bot.spec.avatar} size={40} state={state} />
            <Stack className="min-w-0" gap="050">
              <Text as="span" truncate weight="emphasis">
                {bot.spec.name}
              </Text>
              <Text as="span" tier="caption" tone="neutral" truncate>
                {subtitle}
              </Text>
            </Stack>
          </Stack>
        }
      />
      {showEmpty ? (
        <Stack align="center" className="min-h-0 flex-1" justify="center">
          <EmptyState
            description={`Ask ${bot.spec.name} to check on your agents, prompt one, or look something up.`}
            icon="smart_toy"
            title="No messages yet"
          />
        </Stack>
      ) : (
        <ChatThread
          key={`${place}-${String(bot.id)}`}
          anchor
          aria-busy={busy}
          className={`min-h-0 flex-1 ${BOT_MESSAGE_SELECTION_CLASS}`}
          jumpLabel="Jump to latest"
        >
          {messages.map((message, index) => {
            const itemKey = `${message.role}-${String(index)}`
            if (message.role === "user") {
              return (
                <ChatMessage key={itemKey} data-message-id={message.id} role="user">
                  <UserMessageContent message={message} />
                </ChatMessage>
              )
            }
            if (message.role === "system") return <ChatEventNotice key={itemKey} message={message} />
            return (
              <ChatMessage key={itemKey} bubble={false} data-message-id={message.id} role="assistant">
                <Stack gap="300">
                  <AssistantParts
                    parts={message.parts}
                    streaming={busy && message === messages.at(-1)}
                    onRetryError={message === messages.at(-1) ? onRetryAssistantError : undefined}
                  />
                </Stack>
              </ChatMessage>
            )
          })}
          {watching ? (
            <ChatMessage key={activeReplying.id} bubble={false} data-message-id={activeReplying.id} role="assistant">
              <Stack gap="300">
                <AssistantParts parts={activeReplying.parts} streaming />
              </Stack>
            </ChatMessage>
          ) : null}
          {activeError === null ? null : (
            <BotApiErrorCard error={activeError} retryDisabled={busy} onDismiss={dismissError} onRetry={retryFailedMessage} />
          )}
        </ChatThread>
      )}
      <BotQueuePanel
        queue={queue}
        onClear={clearQueue}
        onPause={pauseQueue}
        onRemoveItem={removeQueuedItem}
        onResume={resumeQueue}
      />
      <div className="shrink-0 px-4 pt-1 pb-4">
        <Composer
          ref={textareaRef}
          aria-label={`Ask ${bot.spec.name}`}
          attachButton
          attachLabel="Attach files"
          context={composer.notice ?? undefined}
          contextClearLabel="Dismiss compression notice"
          contextIcon="check_circle"
          contextPlacement="above"
          files={composer.files}
          inline="chat"
          mentions={composer.mentions}
          multiple
          placeholder={`Ask ${bot.spec.name}`}
          sendLabel={queueing ? "Queue message" : "Send"}
          stopLabel="Stop"
          streaming={busy && !composer.hasContent}
          trailingActions={
            <Stack align="center" direction="row" gap="050">
              {showEffort ? (
                <ThinkingLevelMenu
                  choices={choices}
                  currentLabel={currentEffort}
                  disabled={busy || savingEffort}
                  value={bot.spec.effort ?? DEFAULT_EFFORT}
                  onChange={onEffortChange}
                />
              ) : null}
              <IconButton disabled icon="mic" label="Voice input" tooltip="Voice input coming soon" variant="tertiary" />
              {queueing ? <IconButton icon="stop" label="Stop" variant="tertiary" onClick={handleStop} /> : null}
            </Stack>
          }
          value={draft}
          onContextClear={composer.notice === null ? undefined : composer.dismissNotice}
          onFileRemove={composer.onFileRemove}
          onFilesSelected={composer.onFilesSelected}
          onKeyDown={composer.onKeyDown}
          onKeyUp={syncSelection}
          onMentionSelect={composer.onMentionSelect}
          onMouseUp={syncSelection}
          onSelect={syncSelection}
          onStop={handleStop}
          onSubmit={composer.submit}
          onValueChange={composer.onValueChange}
        />
      </div>
    </div>
  )
}
