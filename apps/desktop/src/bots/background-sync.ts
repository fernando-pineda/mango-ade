import { useCallback, useEffect, useRef, useState } from "react"
import type { ChatStatus, FileUIPart } from "ai"
import type { AvatarState } from "open-bot-avatar"

import { prepareBotMessagePayload, type PromptInputAttachmentFile } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { appendReport, historyToUi, type BotUIMessage, type UiHistory } from "./chunks"
import { botHistory, stopBot, type StoredHistory, type StoredMessage } from "./ipc"
import {
  claimBotDispatch,
  clearBotQueue,
  dequeueBotMessage,
  enqueueBotMessage,
  getBotQueue,
  pauseBotQueue,
  registerActiveBotChat,
  releaseBotDispatch,
  removeBotQueueItem,
  resumeBotQueue,
  useBotDispatching,
  useBotQueue,
  type BotQueueState,
} from "./queue"
import {
  botHistoryStore,
  botKey,
  currentBotHistorySeq,
  emitBotFailure,
  isNavigatorOnline,
  isPlaceOnline,
  nextBotHistorySeq,
  refreshBots,
  setCachedBotHistory,
  setLiveBotAvatarState,
  subscribeBotReport,
} from "./store"

export function useNetworkOnline(): boolean {
  const [online, setOnline] = useState(() => isNavigatorOnline())
  useEffect(() => {
    const setTrue = () => {
      setOnline(true)
    }
    const setFalse = () => {
      setOnline(false)
    }
    window.addEventListener("online", setTrue)
    window.addEventListener("offline", setFalse)
    return () => {
      window.removeEventListener("online", setTrue)
      window.removeEventListener("offline", setFalse)
    }
  }, [])
  return online
}

export function usePlaceOnline(place: PlaceId): boolean {
  const networkOnline = useNetworkOnline()
  const status = placesStore.use(
    (state) => state.places.find((known) => known.place === place)?.status.kind ?? null,
  )
  return networkOnline && (status === null || status === "connected")
}

export type LoadedBotHistory = {
  key: string
  loaded: UiHistory | null
  error: string | null
  revalidated: boolean
  retrying: boolean
  retry: () => void
}

export function useBotHistory(place: PlaceId, bot: number, version: number): LoadedBotHistory | null {
  const key = `${place}-${String(bot)}-${String(version)}`
  const cacheKey = botKey(place, bot)
  const cached = botHistoryStore.use((current) => current.get(cacheKey) ?? null)
  const [failure, setFailure] = useState<{ key: string; error: string } | null>(null)
  const [revalidatedKey, setRevalidatedKey] = useState<string | null>(null)
  const [retryingKey, setRetryingKey] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const needsRetryRef = useRef(false)

  const retry = useCallback(() => {
    setRetryingKey(key)
    setRetryToken((token) => token + 1)
  }, [key])

  useEffect(() => {
    needsRetryRef.current = cached === null || (failure !== null && failure.key === key)
  }, [cached, failure, key])

  useEffect(() => {
    const placeStatus = () =>
      placesStore.get().places.find((known) => known.place === place)?.status.kind ?? null
    let previousStatus = placeStatus()
    const triggerRetry = () => {
      if (needsRetryRef.current && isPlaceOnline(place)) {
        retry()
      }
    }
    const unsubPlaces = placesStore.subscribe(() => {
      const nextStatus = placeStatus()
      const prev = previousStatus
      previousStatus = nextStatus
      if (nextStatus === "connected" && prev !== "connected") {
        triggerRetry()
      }
    })
    window.addEventListener("online", triggerRetry)
    return () => {
      unsubPlaces()
      window.removeEventListener("online", triggerRetry)
    }
  }, [place, retry])

  useEffect(() => {
    let active = true
    const seq = nextBotHistorySeq(place, bot)
    botHistory(place, bot).then(
      (stored) => {
        if (!active) return
        if (!setCachedBotHistory(place, bot, historyToUi(stored), seq)) return
        setFailure((previous) => (previous?.key === key ? null : previous))
        setRetryingKey((previous) => (previous === key ? null : previous))
        setRevalidatedKey(key)
      },
      (reason: unknown) => {
        if (!active || seq !== currentBotHistorySeq(place, bot)) return
        setFailure({ key, error: String(reason) })
        setRetryingKey((previous) => (previous === key ? null : previous))
        setRevalidatedKey(key)
      },
    )
    return () => {
      active = false
    }
  }, [place, bot, version, key, retryToken])

  const error = failure?.key === key ? failure.error : null
  if (cached === null && error === null) return null
  return {
    key,
    loaded: cached,
    error,
    revalidated: revalidatedKey === key,
    retrying: retryingKey === key,
    retry,
  }
}

type SyncOptions = {
  place: PlaceId
  bot: number
  status: ChatStatus
  messages: BotUIMessage[]
  history: BotUIMessage[]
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
  onHistorySynced?: (history: UiHistory) => void
  onSyncingChange?: (syncing: boolean) => void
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
  let pendingResync = false
  let previousStatus = actions.getStatus()
  let hasInitializedPlaceStatus = false
  let previousPlaceStatus: PlaceSnapshot["status"]["kind"] | null = null
  const isStopping = () => actions.isStopping?.() ?? false

  const settleAfterStream = async () => {
    for (;;) {
      if (isStopping()) return
      const gen = generation
      const latest = await actions.fetchHistory(place, bot)
      if (actions.isUnmounted() || isStopping()) return
      void actions.refreshBots(place)
      const ui = historyToUi(latest)
      if (latest.replying === null) {
        if (generation !== gen || pendingReportAttach) {
          pendingReportAttach = false
          continue
        }
        actions.setWatchingReplying(null)
        actions.clearError()
        actions.setMessages(ui.messages)
        actions.onHistorySynced?.({ messages: ui.messages, replying: null })
        return
      }
      if (isActiveStatus(actions.getStatus())) return
      actions.clearError()
      actions.setMessages(ui.messages)
      actions.setWatchingReplying(ui.replying)
      actions.onHistorySynced?.(ui)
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
    if (isStopping()) return
    if (syncing) {
      if (forceReconnect) pendingResync = true
      return
    }
    syncing = true
    actions.onSyncingChange?.(true)
    try {
      for (;;) {
        pendingResync = false
        const gen = generation
        void actions.refreshBots(place)
        const stored = await actions.fetchHistory(place, bot)
        if (actions.isUnmounted() || isStopping()) return
        if (generation !== gen) continue
        const active = isActiveStatus(actions.getStatus())
        const ui = historyToUi(stored)
        if (stored.replying !== null) {
          if (!active || forceReconnect) {
            if (active) await actions.stop()
            if (actions.isUnmounted() || isStopping()) return
            pendingReportAttach = false
            actions.clearError()
            actions.setMessages(ui.messages)
            actions.setWatchingReplying(ui.replying)
            actions.onHistorySynced?.(ui)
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
        actions.setMessages(ui.messages)
        actions.onHistorySynced?.({ messages: ui.messages, replying: null })
        return
      }
    } catch {
      return
    } finally {
      syncing = false
      if (pendingResync && !actions.isUnmounted() && !isStopping()) {
        pendingResync = false
        void syncFromDaemon(true)
      } else {
        pendingResync = false
        actions.onSyncingChange?.(false)
      }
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
    const initialized = hasInitializedPlaceStatus
    const previous = previousPlaceStatus
    hasInitializedPlaceStatus = true
    previousPlaceStatus = nextStatus
    if (nextStatus === "connected" && initialized && previous !== "connected") {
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
    isSyncing: () => syncing,
  }
}

function splitActiveHistory(
  messages: readonly BotUIMessage[],
  active: boolean,
  watchingReplying: BotUIMessage | null,
): UiHistory {
  if (!active) {
    return { messages: [...messages], replying: watchingReplying }
  }
  const last = messages.at(-1)
  if (last?.role === "assistant") {
    return { messages: messages.slice(0, -1), replying: last }
  }
  if (last?.role === "user") {
    return { messages: [...messages], replying: { id: "replying", role: "assistant", parts: [] } }
  }
  return { messages: [...messages], replying: watchingReplying }
}

export function useBotBackgroundSync({
  place,
  bot,
  status,
  messages,
  history,
  initialReplying,
  setMessages,
  resumeStream,
  stop,
  clearError,
}: SyncOptions): {
  activeReplying: BotUIMessage | null
  stopTurn: (onFailure: (message: string | null) => void) => void
  resyncing: boolean
} {
  const [resyncing, setResyncing] = useState(false)
  const [replyingOverride, setReplyingOverride] = useState<{
    base: BotUIMessage | null
    value: BotUIMessage | null
  } | null>(null)
  const watchingReplying =
    replyingOverride !== null && replyingOverride.base === initialReplying ? replyingOverride.value : initialReplying
  const initialReplyingRef = useRef(initialReplying)
  const setWatchingReplying = useCallback((next: BotUIMessage | null) => {
    setReplyingOverride({ base: initialReplyingRef.current, value: next })
  }, [])
  const statusRef = useRef<ChatStatus>(status)
  const prevCommittedStatusRef = useRef<ChatStatus>(status)
  const messagesRef = useRef(messages)
  const watchingReplyingRef = useRef(watchingReplying)
  const lastAppliedHistoryRef = useRef(history)
  const lastAppliedReplyingRef = useRef(initialReplying)
  const stoppingRef = useRef(false)
  const mountedRef = useRef(true)
  const actionsRef = useRef({ setMessages, resumeStream, stop, clearError })
  const controllerRef = useRef<ReturnType<typeof createBotSyncController> | null>(null)

  useEffect(() => {
    actionsRef.current = { setMessages, resumeStream, stop, clearError }
  }, [setMessages, resumeStream, stop, clearError])

  useEffect(() => {
    initialReplyingRef.current = initialReplying
    messagesRef.current = messages
    watchingReplyingRef.current = watchingReplying
  }, [initialReplying, messages, watchingReplying])

  useEffect(() => {
    statusRef.current = status
    controllerRef.current?.onStatusChange(status)
    const previous = prevCommittedStatusRef.current
    prevCommittedStatusRef.current = status
    if (!isActiveStatus(status) && isActiveStatus(previous)) {
      if (status === "error") {
        if (isPlaceOnline(place)) emitBotFailure(place, bot, "The bot turn failed.")
      } else {
        lastAppliedHistoryRef.current = messages
        setCachedBotHistory(place, bot, { messages, replying: null })
      }
    }
  }, [place, bot, status, messages])

  useEffect(() => {
    const historyChanged = history !== lastAppliedHistoryRef.current
    const replyingChanged = initialReplying !== lastAppliedReplyingRef.current
    if (!historyChanged && !replyingChanged) return
    lastAppliedHistoryRef.current = history
    lastAppliedReplyingRef.current = initialReplying
    if (isActiveStatus(statusRef.current) || stoppingRef.current) return
    if (historyChanged && history !== messagesRef.current) {
      actionsRef.current.clearError()
      actionsRef.current.setMessages(history)
    }
  }, [history, initialReplying])


  useEffect(() => {
    mountedRef.current = true
    const lifecycle = new AbortController()
    const controller = createBotSyncController(place, bot, {
      getStatus: () => statusRef.current,
      isUnmounted: () => lifecycle.signal.aborted,
      isStopping: () => stoppingRef.current,
      setMessages: (nextMessages) => {
        actionsRef.current.setMessages(nextMessages)
      },
      setWatchingReplying,
      onHistorySynced: (synced) => {
        lastAppliedHistoryRef.current = synced.messages
        lastAppliedReplyingRef.current = synced.replying
        setCachedBotHistory(place, bot, synced)
      },
      onSyncingChange: (next) => {
        if (!lifecycle.signal.aborted) setResyncing(next)
      },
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

      const latestMessages = messagesRef.current
      const active = isActiveStatus(statusRef.current)
      const latestReplying = watchingReplyingRef.current
      if (
        statusRef.current !== "error" &&
        (latestMessages !== lastAppliedHistoryRef.current ||
          latestReplying !== lastAppliedReplyingRef.current ||
          active)
      ) {
        setCachedBotHistory(place, bot, splitActiveHistory(latestMessages, active, latestReplying))
      }
    }
  }, [place, bot, setWatchingReplying])

  useEffect(() => {
    if (initialReplying !== null && !isActiveStatus(statusRef.current)) {
      void controllerRef.current?.attachInitial()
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
              const ui = historyToUi(latest)
              lastAppliedHistoryRef.current = ui.messages
              lastAppliedReplyingRef.current = ui.replying
              setWatchingReplying(ui.replying)
              actionsRef.current.clearError()
              actionsRef.current.setMessages(ui.messages)
              setCachedBotHistory(place, bot, ui)
            },
            () => {},
          )
        },
      })
    },
    [place, bot, setWatchingReplying],
  )

  return {
    activeReplying: isActiveStatus(status) ? null : watchingReplying,
    stopTurn,
    resyncing,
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

export function useBotChatLifecycle({
  place,
  bot,
  busy,
  status,
  state,
  revalidated,
  listedReplying,
  offline = false,
  holdQueue = false,
  sendPrepared,
  clearDraft,
  onError,
}: {
  place: PlaceId
  bot: number
  busy: boolean
  status: ChatStatus
  state: AvatarState
  revalidated: boolean
  listedReplying: boolean
  offline?: boolean
  holdQueue?: boolean
  sendPrepared: (payload: { text: string; files: FileUIPart[] }) => Promise<void>
  clearDraft: () => void
  onError: (message: string | null) => void
}): {
  queue: BotQueueState
  submitMessage: (message: { text: string; files: readonly PromptInputAttachmentFile[] }) => Promise<void>
  pauseBeforeStop: () => void
  pauseQueue: () => void
  resumeQueue: () => void
  clearQueue: () => void
  removeQueuedItem: (id: string) => void
} {
  const queue = useBotQueue(place, bot)
  const dispatching = useBotDispatching(place, bot)
  const placeOnline = usePlaceOnline(place)
  const effectiveOffline = offline || !placeOnline
  const busyRef = useRef(busy)
  const dispatchingRef = useRef(dispatching)
  const offlineRef = useRef(effectiveOffline)
  const actionsRef = useRef({ sendPrepared, clearDraft, onError })

  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  useEffect(() => {
    dispatchingRef.current = dispatching
  }, [dispatching])

  useEffect(() => {
    offlineRef.current = effectiveOffline
  }, [effectiveOffline])

  useEffect(() => {
    actionsRef.current = { sendPrepared, clearDraft, onError }
  }, [sendPrepared, clearDraft, onError])

  useEffect(() => {
    const unregister = registerActiveBotChat(place, bot)
    return () => {
      unregister()
      setLiveBotAvatarState(place, bot, null)
      if (busyRef.current || getBotQueue(place, bot).items.length > 0) {
        void refreshBots(place)
      }
    }
  }, [place, bot])

  useEffect(() => {
    setLiveBotAvatarState(place, bot, state)
  }, [place, bot, state])

  useEffect(() => {
    if (effectiveOffline || holdQueue || busy || status === "error" || dispatching || queue.paused || queue.items.length === 0) {
      return
    }
    if (!revalidated && listedReplying) return
    if (!claimBotDispatch(place, bot)) return

    const next = dequeueBotMessage(place, bot)
    if (next === null) {
      releaseBotDispatch(place, bot)
      return
    }

    void actionsRef.current
      .sendPrepared(next)
      .catch((failure: unknown) => {
        pauseBotQueue(place, bot)
        actionsRef.current.onError(String(failure))
      })
      .finally(() => {
        releaseBotDispatch(place, bot)
      })
  }, [bot, busy, dispatching, effectiveOffline, holdQueue, listedReplying, place, queue.items.length, queue.paused, revalidated, status])

  const submitMessage = useCallback(
    async ({ text, files }: { text: string; files: readonly PromptInputAttachmentFile[] }) => {
      actionsRef.current.onError(null)
      const payload = await prepareBotMessagePayload(text, files)
      if ("error" in payload) {
        actionsRef.current.onError(payload.error)
        return
      }
      if (payload.text.length === 0 && payload.files.length === 0) return
      actionsRef.current.clearDraft()
      const current = getBotQueue(place, bot)
      if (
        offlineRef.current ||
        !isPlaceOnline(place) ||
        busyRef.current ||
        dispatchingRef.current ||
        current.items.length > 0 ||
        current.paused
      ) {
        const queued = enqueueBotMessage(place, bot, payload)
        if (!queued.ok) actionsRef.current.onError(queued.error)
        return
      }
      void actionsRef.current.sendPrepared(payload).catch((failure: unknown) => {
        actionsRef.current.onError(String(failure))
      })
    },
    [bot, place],
  )

  const pauseBeforeStop = useCallback(() => {
    if (getBotQueue(place, bot).items.length > 0) pauseBotQueue(place, bot)
  }, [place, bot])

  const pauseQueue = useCallback(() => {
    pauseBotQueue(place, bot)
  }, [place, bot])

  const resumeQueue = useCallback(() => {
    resumeBotQueue(place, bot)
  }, [place, bot])

  const clearQueue = useCallback(() => {
    clearBotQueue(place, bot)
  }, [place, bot])

  const removeQueuedItem = useCallback(
    (id: string) => {
      removeBotQueueItem(place, bot, id)
    },
    [place, bot],
  )

  return {
    queue,
    submitMessage,
    pauseBeforeStop,
    pauseQueue,
    resumeQueue,
    clearQueue,
    removeQueuedItem,
  }
}
