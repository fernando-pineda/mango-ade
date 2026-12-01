import { useEffect, useState } from "react"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { Button } from "@/components/ui/button"
import type { PlaceId } from "@/lib/ipc"
import { dismissBotToastsForBot } from "@/notifications/bot-notifications"

import { useBotHistory } from "./background-sync"
import { BotChat } from "./chat"
import { effortLabel } from "./effort"
import { ComposioDialog } from "./composio-dialog"
import { saveBot, type Bot, type Provider } from "./ipc"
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
  onOpenConnectMcps,
  onOpenTasks,
  onOpenScreen,
  onEditBot,
  onDeleteBot,
}: {
  onOpenConnectMcps: () => void
  onOpenTasks: () => void
  onOpenScreen: () => void
  onEditBot: () => void
  onDeleteBot: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        aria-label="Connect MCPs"
        data-connect-mcps=""
        size="sm"
        title="Connect MCPs"
        type="button"
        variant="outline"
        onClick={onOpenConnectMcps}
      >
        <BlocksIcon animateOnHover size={14} />
        Connect MCPs
      </Button>
      <Button
        aria-label="Automated tasks"
        data-automated-tasks=""
        size="sm"
        title="Automated tasks"
        type="button"
        variant="outline"
        onClick={onOpenTasks}
      >
        <LayersIcon animateOnHover size={14} />
        Automated tasks
      </Button>
      <Button aria-label="View screen" size="icon-sm" title="View screen" type="button" variant="ghost" onClick={onOpenScreen}>
        <MaximizeIcon animateOnHover size={14} />
      </Button>
      <Button aria-label="Edit bot" size="icon-sm" title="Edit bot" type="button" variant="ghost" onClick={onEditBot}>
        <PencilIcon animateOnHover size={14} />
      </Button>
      <Button aria-label="Delete bot" size="icon-sm" title="Delete bot" type="button" variant="ghost" onClick={onDeleteBot}>
        <Trash2Icon animateOnHover size={14} />
      </Button>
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
  const history = useBotHistory(place, bot.id, version)
  const matchedProvider = providers?.find((candidate) => candidate.id === bot.spec.provider)
  const provider = matchedProvider?.label ?? bot.spec.provider
  const efforts = matchedProvider?.efforts ?? []
  const activeEffort = effortLabel(efforts, bot.spec.effort)
  const subtitle = [provider, bot.spec.model, activeEffort].filter((part): part is string => part !== null).join(" · ")

  if (history === null) return <p className="px-4 py-3 text-muted-foreground">Loading…</p>
  if (history.loaded === null) {
    return (
      <p className="px-4 py-3 break-words text-destructive" role="alert">
        {history.error}
      </p>
    )
  }

  const actions = (
    <BotHeaderActions
      onDeleteBot={() => { botDeletionStore.set({ place, bot }) }}
      onEditBot={() => { botEditorStore.set({ place, bot }) }}
      onOpenConnectMcps={() => { setComposioOpen(true) }}
      onOpenScreen={() => { setScreenOpen(true) }}
      onOpenTasks={() => { setTasksOpen(true) }}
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
        subtitle={effortFailure ?? (history.error === null ? subtitle : `Could not refresh: ${history.error}`)}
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
