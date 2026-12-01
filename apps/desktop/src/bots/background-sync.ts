import { useCallback, useEffect, useRef, useState } from "react"
import type { ChatStatus } from "ai"

import type { PlaceId } from "@/lib/ipc"

import { historyToUi, storedToUi, type BotUIMessage, type UiHistory } from "./chunks"
import { botHistory, stopBot } from "./ipc"
import { refreshBots } from "./store"

export type LoadedBotHistory = {
  key: string
  loaded: UiHistory | null
  error: string | null
}

export function useBotHistory(place: PlaceId, bot: number, version: number): LoadedBotHistory | null {
  const key = `${place}-${String(bot)}-${String(version)}`
  const [history, setHistory] = useState<LoadedBotHistory | null>(null)

  useEffect(() => {
    let active = true
    botHistory(place, bot).then(
      (stored) => {
        if (active) setHistory({ key, loaded: historyToUi(stored), error: null })
      },
      (failure: unknown) => {
        if (!active) return
        setHistory((previous) =>
          previous?.key === key && previous.loaded !== null
            ? { ...previous, error: String(failure) }
            : { key, loaded: null, error: String(failure) },
        )
      },
    )
    return () => {
      active = false
    }
  }, [place, bot, key])

  return history?.key === key ? history : null
}

type SyncOptions = {
  place: PlaceId
  bot: number
  status: ChatStatus
  initialReplying: BotUIMessage | null
  setMessages: (messages: BotUIMessage[] | ((messages: BotUIMessage[]) => BotUIMessage[])) => void
  resumeStream: () => Promise<void>
  stop: () => Promise<void>
  clearError: () => void
}

function isActiveStatus(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming"
}

export function useBotBackgroundSync({
  place,
  bot,
  status,
  initialReplying,
  setMessages,
  resumeStream,
  stop,
  clearError,
}: SyncOptions): {
  activeReplying: BotUIMessage | null
  stopTurn: (onFailure: (message: string | null) => void) => void
} {
  const [watchingReplying, setWatchingReplying] = useState<BotUIMessage | null>(initialReplying)
  const statusRef = useRef<ChatStatus>(status)
  const previousStatusRef = useRef<ChatStatus>(status)
  const syncingRef = useRef(false)
  const stoppingRef = useRef(false)
  const mountedRef = useRef(true)
  const hiddenRef = useRef(false)
  const actionsRef = useRef({ setMessages, resumeStream, stop, clearError })

  useEffect(() => {
    actionsRef.current = { setMessages, resumeStream, stop, clearError }
  }, [setMessages, resumeStream, stop, clearError])

  useEffect(() => {
    const previous = previousStatusRef.current
    statusRef.current = status
    previousStatusRef.current = status
    if (!isActiveStatus(status) && isActiveStatus(previous)) {
      void refreshBots(place)
    }
  }, [place, status])

  useEffect(() => {
    mountedRef.current = true
    const lifecycle = new AbortController()
    const isUnmounted = () => lifecycle.signal.aborted
    const isStopping = () => stoppingRef.current

    const loadFinalHistoryIfIdle = async () => {
      if (isStopping()) return
      const latest = await botHistory(place, bot)
      if (isUnmounted() || isStopping()) return
      void refreshBots(place)
      if (latest.replying === null) {
        setWatchingReplying(null)
        actionsRef.current.clearError()
        actionsRef.current.setMessages(storedToUi(latest.messages))
      }
    }

    const syncFromDaemon = async (forceReconnect: boolean) => {
      if (syncingRef.current || isStopping()) return
      syncingRef.current = true
      try {
        void refreshBots(place)
        const stored = await botHistory(place, bot)
        if (isUnmounted() || isStopping()) return
        const active = isActiveStatus(statusRef.current)
        if (stored.replying !== null) {
          if (!active || forceReconnect) {
            if (active) await actionsRef.current.stop()
            if (isUnmounted() || isStopping()) return
            actionsRef.current.clearError()
            actionsRef.current.setMessages(storedToUi(stored.messages))
            setWatchingReplying(historyToUi(stored).replying)
            await actionsRef.current.resumeStream()
            if (isUnmounted() || isStopping()) return
            await loadFinalHistoryIfIdle()
          }
          return
        }
        setWatchingReplying(null)
        if (active) await actionsRef.current.stop()
        if (isUnmounted() || isStopping()) return
        actionsRef.current.clearError()
        actionsRef.current.setMessages(storedToUi(stored.messages))
      } catch {
        return
      } finally {
        syncingRef.current = false
      }
    }

    if (initialReplying !== null && !isActiveStatus(statusRef.current)) {
      void actionsRef.current
        .resumeStream()
        .then(() => loadFinalHistoryIfIdle())
        .catch(() => {
          if (!isUnmounted()) setWatchingReplying(null)
        })
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenRef.current = true
        return
      }
      const wasHidden = hiddenRef.current
      hiddenRef.current = false
      void syncFromDaemon(wasHidden)
    }

    const onFocus = () => {
      void syncFromDaemon(false)
    }

    const onOnline = () => {
      void syncFromDaemon(true)
    }

    document.addEventListener("visibilitychange", onVisibilityChange)
    window.addEventListener("focus", onFocus)
    window.addEventListener("online", onOnline)

    return () => {
      mountedRef.current = false
      lifecycle.abort()
      document.removeEventListener("visibilitychange", onVisibilityChange)
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("online", onOnline)
    }
  }, [place, bot, initialReplying])

  const stopTurn = useCallback(
    (onFailure: (message: string | null) => void) => {
      const running = isActiveStatus(statusRef.current)
      stopBotTurn(place, bot, running, actionsRef.current.stop, onFailure, {
        onStopping: () => {
          stoppingRef.current = true
          setWatchingReplying(null)
        },
        onSettled: () => {
          stoppingRef.current = false
          if (!mountedRef.current) return
          void refreshBots(place)
          void botHistory(place, bot).then(
            (latest) => {
              if (!mountedRef.current) return
              setWatchingReplying(latest.replying === null ? null : historyToUi(latest).replying)
              actionsRef.current.clearError()
              actionsRef.current.setMessages(storedToUi(latest.messages))
            },
            () => {},
          )
        },
      })
    },
    [place, bot],
  )

  return {
    activeReplying: isActiveStatus(status) ? null : watchingReplying,
    stopTurn,
  }
}

export function stopBotTurn(
  place: PlaceId,
  bot: number,
  running: boolean,
  stop: () => Promise<void>,
  onFailure: (message: string | null) => void,
  options?: {
    onStopping?: () => void
    onSettled?: () => void
  },
) {
  onFailure(null)
  options?.onStopping?.()
  if (running) void stop()
  stopBot(place, bot)
    .catch((failure: unknown) => {
      onFailure(`Could not stop the bot: ${String(failure)}`)
    })
    .finally(() => {
      options?.onSettled?.()
    })
}
