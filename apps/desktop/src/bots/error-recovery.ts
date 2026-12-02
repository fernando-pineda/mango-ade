import { useCallback, useMemo, useState } from "react"
import type { FileUIPart } from "ai"

import type { BotUIMessage } from "./chunks"
import { dispatchPreparedBotMessage, payloadFromUserMessage } from "./user-message-content"

export type PreparedBotPayload = {
  text: string
  files: FileUIPart[]
}

function samePayload(a: PreparedBotPayload, b: PreparedBotPayload): boolean {
  if (a.text !== b.text || a.files.length !== b.files.length) return false
  return a.files.every((file, index) => {
    const other = b.files[index]
    return other !== undefined && file.url === other.url && file.mediaType === other.mediaType
  })
}

function findTrailingUserMessage(
  messages: readonly BotUIMessage[],
): { messageId: string; payload: PreparedBotPayload } | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === "user") {
      const payload = payloadFromUserMessage(message)
      return payload === null ? null : { messageId: message.id, payload }
    }
  }
  return null
}

export function useBotErrorRecovery({
  messages,
  error,
  actionError,
  setActionError,
  sendMessage,
  clearError,
  busy,
  offline = false,
}: {
  messages: readonly BotUIMessage[]
  error: Error | undefined
  actionError: string | null
  setActionError: (error: string | null) => void
  sendMessage: (
    message:
      | { text: string; files?: FileUIPart[]; messageId?: string }
      | { files: FileUIPart[]; messageId?: string },
  ) => Promise<void>
  clearError: () => void
  busy: boolean
  offline?: boolean
}) {
  const [lastSentPayload, setLastSentPayload] = useState<PreparedBotPayload | null>(null)

  const sendPrepared = useCallback(
    (payload: PreparedBotPayload) => {
      setActionError(null)
      setLastSentPayload(payload)
      return dispatchPreparedBotMessage(sendMessage, payload)
    },
    [sendMessage, setActionError],
  )

  const retryTarget = useMemo(() => {
    const trailingUser = findTrailingUserMessage(messages)
    if (lastSentPayload !== null) {
      return {
        payload: lastSentPayload,
        messageId:
          trailingUser !== null && samePayload(trailingUser.payload, lastSentPayload)
            ? trailingUser.messageId
            : undefined,
      }
    }
    return trailingUser === null
      ? null
      : { payload: trailingUser.payload, messageId: trailingUser.messageId }
  }, [lastSentPayload, messages])

  const activeError = actionError ?? error?.message ?? null

  const retryFailedMessage = useCallback(() => {
    if (retryTarget === null || offline || busy) return
    setActionError(null)
    clearError()
    setLastSentPayload(retryTarget.payload)
    void dispatchPreparedBotMessage(sendMessage, retryTarget.payload, retryTarget.messageId).catch(
      (failure: unknown) => {
        setActionError(String(failure))
      },
    )
  }, [busy, clearError, offline, retryTarget, sendMessage, setActionError])

  const dismissError = useCallback(() => {
    setActionError(null)
    clearError()
    setLastSentPayload(null)
  }, [clearError, setActionError])

  const retryHandler = retryTarget === null ? undefined : retryFailedMessage

  return {
    sendPrepared,
    activeError,
    retryFailedMessage: retryHandler,
    dismissError,
    onRetryAssistantError: activeError === null && !offline && !busy ? retryHandler : undefined,
  }
}
