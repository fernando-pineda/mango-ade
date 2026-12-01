import { useCallback, useEffect, useRef, useState } from "react"
import type { ChatStatus } from "ai"

import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { appendReport, historyToUi, storedToUi, type BotUIMessage, type UiHistory } from "./chunks"
import { botHistory, stopBot, type StoredHistory, type StoredMessage } from "./ipc"
import { refreshBots, subscribeBotReport } from "./store"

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

export type BotSyncActions = {
  getStatus: () => ChatStatus
  isUnmounted: () => boolean
  isStopping?: () => boolean
  setMessages: (messages: BotUIMessage[] | ((messages: BotUIMessage[]) => BotUIMessage[])) => void
  setWatchingReplying: (replying: BotUIMessage | null) => void
  resumeStream: () => Promise<void>
  stop: () => Promise<void>
  clearError: () => void
  fetchHistory: (place: PlaceId, bot: number) => Promise<StoredHistory>
  refreshBots: (place: PlaceId) => Promise<void>
}

function isActiveStatus(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming"
}

export function createBotSyncController(place: PlaceId, bot: number, actions: BotSyncActions) {
  let syncing = false
  let hidden = false
  let generation = 0
  let pendingReportAttach = false
  let previousStatus = actions.getStatus()
  let previousPlaceStatus: PlaceSnapshot["status"]["kind"] | null = null
  const isStopping = () => actions.isStopping?.() ?? false

  const settleAfterStream = async () => {
    for (;;) {
      if (isStopping()) return
      const gen = generation
      const latest = await actions.fetchHistory(place, bot)
      if (actions.isUnmounted() || isStopping()) return
      void actions.refreshBots(place)
      if (latest.replying === null) {
        if (generation !== gen || pendingReportAttach) {
          pendingReportAttach = false
          continue
        }
        actions.setWatchingReplying(null)
        actions.clearError()
        actions.setMessages(storedToUi(latest.messages))
        return
      }
      if (isActiveStatus(actions.getStatus())) return
      actions.clearError()
      actions.setMessages(storedToUi(latest.messages))
      actions.setWatchingReplying(historyToUi(latest).replying)
      pendingReportAttach = false
      await actions.resumeStream()
      if (actions.isUnmounted() || isStopping()) return
    }
  }

  const attachFromReport = async () => {
    if (isStopping()) return
    if (syncing) {
      pendingReportAttach = true
      return
    }
    syncing = true
    try {
      pendingReportAttach = false
      actions.clearError()
      void actions.refreshBots(place)
      await actions.resumeStream()
      if (actions.isUnmounted() || isStopping()) return
      await settleAfterStream()
    } catch {
      if (!actions.isUnmounted()) actions.setWatchingReplying(null)
    } finally {
      syncing = false
    }
  }

  const attachInitial = async () => {
    if (syncing || isStopping() || isActiveStatus(actions.getStatus())) return
    syncing = true
    try {
      await actions.resumeStream()
      if (actions.isUnmounted() || isStopping()) return
      await settleAfterStream()
    } catch {
      if (!actions.isUnmounted()) actions.setWatchingReplying(null)
    } finally {
      syncing = false
    }
  }

  const syncFromDaemon = async (forceReconnect: boolean) => {
    if (syncing || isStopping()) return
    syncing = true
    try {
      for (;;) {
        const gen = generation
        void actions.refreshBots(place)
        const stored = await actions.fetchHistory(place, bot)
        if (actions.isUnmounted() || isStopping()) return
        if (generation !== gen) continue
        const active = isActiveStatus(actions.getStatus())
        if (stored.replying !== null) {
          if (!active || forceReconnect) {
            if (active) await actions.stop()
            if (actions.isUnmounted() || isStopping()) return
            pendingReportAttach = false
            actions.clearError()
            actions.setMessages(storedToUi(stored.messages))
            actions.setWatchingReplying(historyToUi(stored).replying)
            await actions.resumeStream()
            if (actions.isUnmounted() || isStopping()) return
            await settleAfterStream()
          }
          return
        }
        actions.setWatchingReplying(null)
        if (active) await actions.stop()
        if (actions.isUnmounted() || isStopping()) return
        if (generation !== gen) continue
        actions.clearError()
        actions.setMessages(storedToUi(stored.messages))
        return
      }
    } catch {
      return
    } finally {
      syncing = false
    }
  }

  const onReport = (report: StoredMessage) => {
    generation += 1
    actions.setMessages((current) => appendReport(current, report))
    void actions.refreshBots(place)
    if (report.kind !== "agent-report") return
    if (isActiveStatus(actions.getStatus()) || syncing) {
      pendingReportAttach = true
      return
    }
    void attachFromReport()
  }

  const onStatusChange = (status: ChatStatus) => {
    const previous = previousStatus
    previousStatus = status
    if (!isActiveStatus(status) && isActiveStatus(previous)) {
      void actions.refreshBots(place)
      if (pendingReportAttach && !syncing) {
        pendingReportAttach = false
        void attachFromReport()
      }
    }
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      hidden = true
      return
    }
    const wasHidden = hidden
    hidden = false
    void syncFromDaemon(wasHidden)
  }

  const onPlaceStatusChange = (nextStatus: PlaceSnapshot["status"]["kind"] | null) => {
    const previous = previousPlaceStatus
    previousPlaceStatus = nextStatus
    if (nextStatus === "connected" && previous !== null && previous !== "connected") {
      void syncFromDaemon(true)
    }
  }

  return {
    attachInitial,
    attachFromReport,
    syncFromDaemon,
    onReport,
    onStatusChange,
    onVisibilityChange,
    onPlaceStatusChange,
  }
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
  const stoppingRef = useRef(false)
  const mountedRef = useRef(true)
  const actionsRef = useRef({ setMessages, resumeStream, stop, clearError })
  const controllerRef = useRef<ReturnType<typeof createBotSyncController> | null>(null)

  useEffect(() => {
    actionsRef.current = { setMessages, resumeStream, stop, clearError }
  }, [setMessages, resumeStream, stop, clearError])

  useEffect(() => {
    statusRef.current = status
    controllerRef.current?.onStatusChange(status)
  }, [status])

  useEffect(() => {
    mountedRef.current = true
    const lifecycle = new AbortController()
    const controller = createBotSyncController(place, bot, {
      getStatus: () => statusRef.current,
      isUnmounted: () => lifecycle.signal.aborted,
      isStopping: () => stoppingRef.current,
      setMessages: (messages) => {
        actionsRef.current.setMessages(messages)
      },
      setWatchingReplying,
      resumeStream: () => actionsRef.current.resumeStream(),
      stop: () => actionsRef.current.stop(),
      clearError: () => {
        actionsRef.current.clearError()
      },
      fetchHistory: botHistory,
      refreshBots,
    })
    controllerRef.current = controller

    const unsubReport = subscribeBotReport(place, bot, controller.onReport)
    if (initialReplying !== null && !isActiveStatus(statusRef.current)) {
      void controller.attachInitial()
    }

    const onFocus = () => {
      void controller.syncFromDaemon(false)
    }

    const onOnline = () => {
      void controller.syncFromDaemon(true)
    }

    const placeStatus = (): PlaceSnapshot["status"]["kind"] | null =>
      placesStore.get().places.find((known) => known.place === place)?.status.kind ?? null
    controller.onPlaceStatusChange(placeStatus())
    const unsubPlaces = placesStore.subscribe(() => {
      controller.onPlaceStatusChange(placeStatus())
    })

    document.addEventListener("visibilitychange", controller.onVisibilityChange)
    window.addEventListener("focus", onFocus)
    window.addEventListener("online", onOnline)

    return () => {
      mountedRef.current = false
      lifecycle.abort()
      if (controllerRef.current === controller) controllerRef.current = null
      unsubReport()
      unsubPlaces()
      document.removeEventListener("visibilitychange", controller.onVisibilityChange)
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
