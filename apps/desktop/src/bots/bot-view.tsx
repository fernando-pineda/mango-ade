import { useEffect, useState } from "react"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PhoneIcon } from "./call-icons"
import { Button } from "@/components/ui/button"
import type { PlaceId } from "@/lib/ipc"
import { dismissBotToastsForBot } from "@/notifications/bot-notifications"
import { settingsSectionStore, viewStore } from "@/state/view"

import { useBotHistory } from "./background-sync"
import { callStore, isVoiceConfigured, startCallWithBot, voiceSettingsCacheStore } from "./calls-store"
import { BotChat } from "./chat"
import { BotApiErrorCard } from "./error-card"
import { formatBotApiError } from "./error-format"
import { effortLabel } from "./effort"
import { BotHeaderMenu } from "./header-menu"
import { ComposioDialog } from "./composio-dialog"
import { refreshBot, saveBot, type Bot, type Provider } from "./ipc"
import { ScreenDialog } from "./screen-dialog"
import { TasksDialog } from "./tasks-dialog"
import {
  botActivityStore,
  botDeletionStore,
  botEditorStore,
  botKey,
  botsStore,
  chatRevisionStore,
  loadProviders,
  markBotSeen,
  refreshBots,
  shownBotStore,
} from "./store"


export function BotHeaderActions({
  onStartCall,
  callDisabled = false,
  callLabel = "Call bot",
  onOpenConnectMcps,
  onOpenTasks,
  onOpenScreen,
  onEditBot,
  onRefreshSession,
  onDeleteBot,
}: {
  onStartCall?: () => void
  callDisabled?: boolean
  callLabel?: string
  onOpenConnectMcps: () => void
  onOpenTasks: () => void
  onOpenScreen: () => void
  onEditBot: () => void
  onRefreshSession?: () => void
  onDeleteBot: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {onStartCall ? (
        <Button
          aria-label={callLabel}
          data-bot-action="call-bot"
          disabled={callDisabled}
          size="icon-sm"
          title={callLabel}
          type="button"
          variant="ghost"
          onClick={onStartCall}
        >
          <PhoneIcon animateOnHover size={14} />
        </Button>
      ) : null}
      <Button aria-label="View screen" size="icon-sm" title="View screen" type="button" variant="ghost" onClick={onOpenScreen}>
        <MaximizeIcon animateOnHover size={14} />
      </Button>
      <BotHeaderMenu
        onDeleteBot={onDeleteBot}
        onEditBot={onEditBot}
        onOpenConnectMcps={onOpenConnectMcps}
        onOpenTasks={onOpenTasks}
        onRefreshSession={onRefreshSession}
      />
    </div>
  )
}

function ChatPane({
  place,
  bot,
  listedReplying,
  providers,
}: {
  place: PlaceId
  bot: Bot
  listedReplying: boolean
  providers: readonly Provider[] | null
}) {
  const version = chatRevisionStore.use((current) => current)
  const [screenOpen, setScreenOpen] = useState(false)
  const [composioOpen, setComposioOpen] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [savingEffort, setSavingEffort] = useState(false)
  const [effortFailure, setEffortFailure] = useState<string | null>(null)
  const [callFailure, setCallFailure] = useState<string | null>(null)
  const [refreshFailure, setRefreshFailure] = useState<string | null>(null)
  const callBusy = callStore.use((current) => current.busy || current.call !== null)
  const voiceReady = voiceSettingsCacheStore.use((cache) => isVoiceConfigured(cache.get(place)))
  const history = useBotHistory(place, bot.id, version)
  const matchedProvider = providers?.find((candidate) => candidate.id === bot.spec.provider)
  const provider = matchedProvider?.label ?? bot.spec.provider
  const efforts = matchedProvider?.efforts ?? []
  const activeEffort = effortLabel(efforts, bot.spec.effort)
  const subtitle = [provider, bot.spec.model, activeEffort].filter((part): part is string => part !== null).join(" · ")

  if (history === null) return <p className="px-4 py-3 text-muted-foreground">Loading…</p>
  if (history.loaded === null) {
    return history.error === null ? null : (
      <div className="p-4">
        <BotApiErrorCard
          error={history.error}
          retrying={history.retrying}
          onRetry={() => {
            history.retry()
          }}
        />
      </div>
    )
  }

  const actions = (
    <BotHeaderActions
      callDisabled={callBusy}
      callLabel={voiceReady ? "Call bot" : "Set up voice calls"}
      onStartCall={() => {
        if (!voiceReady) {
          settingsSectionStore.set("voice")
          viewStore.set("settings")
          return
        }
        setCallFailure(null)
        void startCallWithBot(place, bot.id).catch((failure: unknown) => {
          setCallFailure(String(failure))
        })
      }}
      onDeleteBot={() => { botDeletionStore.set({ place, bot }) }}
      onEditBot={() => { botEditorStore.set({ place, bot }) }}
      onOpenConnectMcps={() => { setComposioOpen(true) }}
      onOpenScreen={() => { setScreenOpen(true) }}
      onOpenTasks={() => { setTasksOpen(true) }}
      onRefreshSession={() => {
        setRefreshFailure(null)
        void refreshBot(place, bot.id).catch((failure: unknown) => {
          setRefreshFailure(String(failure))
        })
      }}
    />
  )

  return (
    <>
      <BotChat
        key={history.key}
        actions={actions}
        bot={bot}
        efforts={efforts}
        history={history.loaded.messages}
        listedReplying={listedReplying}
        place={place}
        revalidated={history.revalidated}
        replying={history.loaded.replying}
        savingEffort={savingEffort}
        subtitle={
          callFailure ??
          refreshFailure ??
          effortFailure ??
          (history.error === null ? subtitle : `Could not refresh: ${formatBotApiError(history.error).summary}`)
        }
        onEffortChange={(nextEffort) => {
          setSavingEffort(true)
          setEffortFailure(null)
          saveBot(place, bot.id, { ...bot.spec, effort: nextEffort })
            .then(() => refreshBots(place))
            .then(
              () => {
                setSavingEffort(false)
              },
              (failure: unknown) => {
                setSavingEffort(false)
                setEffortFailure(`Could not update effort: ${String(failure)}`)
              },
            )
        }}
      />
      <ScreenDialog bot={bot} open={screenOpen} place={place} onOpenChange={setScreenOpen} />
      <ComposioDialog bot={bot} open={composioOpen} place={place} onOpenChange={setComposioOpen} />
      <TasksDialog bot={bot} open={tasksOpen} place={place} onOpenChange={setTasksOpen} />
    </>
  )
}

export function BotView() {
  const shown = shownBotStore.use((current) => current)
  const placeBots = botsStore.use((current) => (shown === null ? undefined : current.get(shown.place)))
  const listedBot = placeBots?.bots.find((listed) => listed.bot.id === shown?.bot)
  const bot = listedBot?.bot
  const needsProviders = shown !== null && placeBots !== undefined && placeBots.providers === null
  const lastActivityMs = botActivityStore.use((current) =>
    shown === null ? 0 : (current[botKey(shown.place, shown.bot)] ?? 0),
  )
  useEffect(() => {
    if (needsProviders) void loadProviders(shown.place)
  }, [needsProviders, shown])
  useEffect(() => {
    if (shown === null || bot === undefined) return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return
    markBotSeen(shown.place, shown.bot, lastActivityMs)
    dismissBotToastsForBot(shown.place, shown.bot)
  }, [shown, bot, lastActivityMs])

  return (
    <section className="flex h-full flex-col" data-screen="bots">
      {shown === null || bot === undefined ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
          <BotIcon animate loop size={32} />
          <p>Choose a bot in the sidebar, or add one with +.</p>
        </div>
      ) : (
        <ChatPane
          key={`${shown.place}-${String(bot.id)}`}
          bot={bot}
          listedReplying={listedBot?.replying ?? false}
          place={shown.place}
          providers={placeBots?.providers ?? null}
        />
      )}
    </section>
  )
}
