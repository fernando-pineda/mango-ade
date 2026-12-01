import { useEffect, useState } from "react"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { BrushIcon } from "@/components/animate-ui/icons/brush"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { Button } from "@/components/ui/button"
import type { PlaceId } from "@/lib/ipc"

import { BotChat } from "./chat"
import { historyToUi, type UiHistory } from "./chunks"
import { effortLabel } from "./effort"
import { botHistory, saveBot, type Bot, type Provider } from "./ipc"
import { ComposioDialog } from "./composio-dialog"
import { ScreenDialog } from "./screen-dialog"
import { botDeletionStore, botEditorStore, botsStore, chatRevisionStore, clearChat, loadProviders, refreshBots, shownBotStore } from "./store"

const WATCH_INTERVAL_MS = 1500

type History = { key: string; loaded: UiHistory | null; revision: number; error: string | null }

function useHistory(place: PlaceId, bot: number, version: number): History | null {
  const botKey = `${place}-${String(bot)}`
  const key = `${botKey}-${String(version)}`
  const [history, setHistory] = useState<History | null>(null)
  const [tick, setTick] = useState(0)
  const sameBot = history !== null && history.key.startsWith(`${botKey}-`)
  const replying = sameBot && history.loaded?.replying != null
  useEffect(() => {
    let current = true
    botHistory(place, bot).then(
      (stored) => {
        if (current) setHistory({ key, loaded: historyToUi(stored), revision: stored.messages.at(-1)?.sentAtMs ?? 0, error: null })
      },
      (failure: unknown) => {
        if (!current) return
        setHistory((previous) =>
          previous?.key.startsWith(`${botKey}-`) && previous.loaded !== null
            ? { ...previous, error: String(failure) }
            : { key, loaded: null, revision: 0, error: String(failure) },
        )
      },
    )
    return () => {
      current = false
    }
  }, [place, bot, botKey, key, tick])
  useEffect(() => {
    if (!replying) return
    const timer = setTimeout(() => {
      setTick((count) => count + 1)
    }, WATCH_INTERVAL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [replying, history])
  return sameBot ? history : null
}

function ChatPane({ place, bot, providers }: { place: PlaceId; bot: Bot; providers: readonly Provider[] | null }) {
  const version = chatRevisionStore.use((current) => current)
  const [screenOpen, setScreenOpen] = useState(false)
  const [composioOpen, setComposioOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearFailure, setClearFailure] = useState<string | null>(null)
  const [savingEffort, setSavingEffort] = useState(false)
  const [effortFailure, setEffortFailure] = useState<string | null>(null)
  const history = useHistory(place, bot.id, version)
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
    <div className="flex shrink-0 items-center gap-1">
      <Button
        aria-label="Conectar MCPs"
        data-connect-mcps=""
        size="sm"
        title="Conectar MCPs y tareas automatizadas"
        type="button"
        variant="outline"
        onClick={() => {
          setComposioOpen(true)
        }}
      >
        <BlocksIcon animateOnHover size={14} />
        Conectar MCPs
      </Button>
      <Button aria-label="View screen" size="icon-sm" title="View screen" type="button" variant="ghost" onClick={() => { setScreenOpen(true) }}>
        <MaximizeIcon animateOnHover size={14} />
      </Button>
      <Button
        aria-label="Clear conversation"
        disabled={clearing}
        size="icon-sm"
        title="Clear conversation"
        type="button"
        variant="ghost"
        onClick={() => {
          setClearing(true)
          setClearFailure(null)
          clearChat(place, bot.id).then(
            () => {
              setClearing(false)
            },
            (failure: unknown) => {
              setClearing(false)
              setClearFailure(`Could not clear: ${String(failure)}`)
            },
          )
        }}
      >
        <BrushIcon animateOnHover size={14} />
      </Button>
      <Button aria-label="Edit bot" size="icon-sm" title="Edit bot" type="button" variant="ghost" onClick={() => { botEditorStore.set({ place, bot }) }}>
        <PencilIcon animateOnHover size={14} />
      </Button>
      <Button aria-label="Delete bot" size="icon-sm" title="Delete bot" type="button" variant="ghost" onClick={() => { botDeletionStore.set({ place, bot }) }}>
        <Trash2Icon animateOnHover size={14} />
      </Button>
    </div>
  )

  return (
    <>
      <BotChat
        key={`${history.key}-${String(history.revision)}`}
        actions={actions}
        bot={bot}
        efforts={efforts}
        history={history.loaded.messages}
        place={place}
        replying={history.loaded.replying}
        savingEffort={savingEffort}
        subtitle={clearFailure ?? effortFailure ?? (history.error === null ? subtitle : `Could not refresh: ${history.error}`)}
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
    </>
  )
}

export function BotView() {
  const shown = shownBotStore.use((current) => current)
  const placeBots = botsStore.use((current) => (shown === null ? undefined : current.get(shown.place)))
  const bot = placeBots?.bots.find((listed) => listed.bot.id === shown?.bot)?.bot
  const needsProviders = shown !== null && placeBots !== undefined && placeBots.providers === null
  useEffect(() => {
    if (needsProviders) void loadProviders(shown.place)
  }, [needsProviders, shown])

  return (
    <section className="flex h-full flex-col" data-screen="bots">
      {shown === null || bot === undefined ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
          <BotIcon animate loop size={32} />
          <p>Choose a bot in the sidebar, or add one with +.</p>
        </div>
      ) : (
        <ChatPane key={`${shown.place}-${String(bot.id)}`} bot={bot} place={shown.place} providers={placeBots?.providers ?? null} />
      )}
    </section>
  )
}
