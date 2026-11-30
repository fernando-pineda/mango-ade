import { useCallback, useEffect, useState } from "react"

import { BotIcon } from "@/components/animate-ui/icons/bot"
import { BrushIcon } from "@/components/animate-ui/icons/brush"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { PlaceSwitch } from "@/components/place-switch"
import { Button } from "@/components/ui/button"
import { HaloButton } from "@/components/ui/halo-button"
import type { PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore } from "@/state/places"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"

import { BotAvatar } from "./bot-avatar"
import { BotDialog } from "./bot-dialog"
import { BotChat } from "./chat"
import { historyToUi, type UiHistory } from "./chunks"
import { botHistory, botProviders, clearBot, deleteBot, listBots, type Bot, type Provider } from "./ipc"
import { ScreenDialog } from "./screen-dialog"

type Loaded = { place: PlaceId; bots: readonly Bot[]; providers: readonly Provider[]; error: null } | { place: PlaceId; bots: null; providers: null; error: string }

function useBots(place: PlaceId | undefined, connected: boolean) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (place === undefined || !connected) return
    let current = true
    Promise.all([listBots(place), botProviders(place)]).then(
      ([bots, providers]) => {
        if (current) setLoaded({ place, bots, providers, error: null })
      },
      (failure: unknown) => {
        if (current) setLoaded({ place, bots: null, providers: null, error: String(failure) })
      },
    )
    return () => {
      current = false
    }
  }, [place, connected, version])

  const reload = useCallback(() => {
    setVersion((count) => count + 1)
  }, [])

  return { loaded: loaded?.place === place ? loaded : null, reload }
}

const WATCH_INTERVAL_MS = 1500

type History = { key: string; loaded: UiHistory | null; revision: number; error: string | null }

function useHistory(place: PlaceId, bot: number, version: number): History | null {
  const key = `${place}-${String(bot)}-${String(version)}`
  const [history, setHistory] = useState<History | null>(null)
  const [tick, setTick] = useState(0)
  const replying = history?.key === key && history.loaded?.replying != null
  useEffect(() => {
    let current = true
    botHistory(place, bot).then(
      (stored) => {
        if (current) setHistory({ key, loaded: historyToUi(stored), revision: stored.messages.at(-1)?.sentAtMs ?? 0, error: null })
      },
      (failure: unknown) => {
        if (!current) return
        setHistory((previous) =>
          previous?.key === key && previous.loaded !== null
            ? { ...previous, error: String(failure) }
            : { key, loaded: null, revision: 0, error: String(failure) },
        )
      },
    )
    return () => {
      current = false
    }
  }, [place, bot, key, tick])
  useEffect(() => {
    if (!replying) return
    const timer = setTimeout(() => {
      setTick((count) => count + 1)
    }, WATCH_INTERVAL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [replying, history])
  return history?.key === key ? history : null
}

function ChatPane({
  place,
  bot,
  providers,
  onEdit,
  onDelete,
}: {
  place: PlaceId
  bot: Bot
  providers: readonly Provider[]
  onEdit: () => void
  onDelete: () => void
}) {
  const [version, setVersion] = useState(0)
  const [screenOpen, setScreenOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearFailure, setClearFailure] = useState<string | null>(null)
  const history = useHistory(place, bot.id, version)
  const provider = providers.find((candidate) => candidate.id === bot.spec.provider)?.label ?? bot.spec.provider
  const subtitle = bot.spec.model === null ? provider : `${provider} · ${bot.spec.model}`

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
          clearBot(place, bot.id).then(
            () => {
              setClearing(false)
              setVersion((count) => count + 1)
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
      <Button aria-label="Edit bot" size="icon-sm" title="Edit bot" type="button" variant="ghost" onClick={onEdit}>
        <PencilIcon animateOnHover size={14} />
      </Button>
      <Button aria-label="Delete bot" size="icon-sm" title="Delete bot" type="button" variant="ghost" onClick={onDelete}>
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
        history={history.loaded.messages}
        place={place}
        replying={history.loaded.replying}
        subtitle={clearFailure ?? (history.error === null ? subtitle : `Could not refresh: ${history.error}`)}
      />
      <ScreenDialog bot={bot} open={screenOpen} place={place} onOpenChange={setScreenOpen} />
    </>
  )
}

function BotRow({ bot, active, onSelect }: { bot: Bot; active: boolean; onSelect: () => void }) {
  return (
    <button
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent hover:text-foreground",
        active ? "bg-accent text-foreground" : "text-muted-foreground",
      )}
      data-bot={bot.id}
      type="button"
      onClick={onSelect}
    >
      <BotAvatar avatar={bot.spec.avatar} size={28} still />
      <span className="truncate">{bot.spec.name}</span>
    </button>
  )
}

export function BotsScreen() {
  const places = placesStore.use((state) => state.places)
  const [chosen, setChosen] = useState<PlaceId | undefined>(undefined)
  const firstConnected = places.find(isConnected)
  if (chosen === undefined && firstConnected !== undefined) setChosen(firstConnected.place)
  const current = places.find((snapshot) => snapshot.place === chosen) ?? places[0]
  const place = current?.place
  const connected = isConnected(current)
  const { loaded, reload } = useBots(place, connected)
  const [selected, setSelected] = useState<number | null>(null)
  const [editor, setEditor] = useState<{ open: boolean; bot: Bot | null }>({ open: false, bot: null })
  const [confirmer, setConfirmer] = useState<{ open: boolean; confirmation: Confirmation | null }>({ open: false, confirmation: null })

  const bots = loaded?.bots ?? []
  const bot = bots.find((candidate) => candidate.id === selected) ?? bots[0]

  return (
    <section className="flex h-full flex-col" data-screen="bots">
      <header className="flex h-10 shrink-0 items-center gap-3 border-b px-4" data-tauri-drag-region>
        <span className="font-medium">Bots</span>
        <div className="flex-1" />
        <PlaceSwitch
          places={places}
          value={place}
          onValueChange={(next) => {
            setChosen(next)
            setSelected(null)
          }}
        />
      </header>
      {place === undefined ? (
        <p className="px-4 py-3 text-muted-foreground">No place configured.</p>
      ) : !connected ? (
        <p className="px-4 py-3 text-muted-foreground">{current?.label} is not connected.</p>
      ) : loaded === null ? (
        <p className="px-4 py-3 text-muted-foreground">Loading…</p>
      ) : loaded.error !== null ? (
        <p className="px-4 py-3 break-words text-destructive" role="alert">
          {loaded.error}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-56 shrink-0 flex-col gap-1 border-r p-2">
            <HaloButton
              className="mb-1"
              type="button"
              onClick={() => {
                setEditor({ open: true, bot: null })
              }}
            >
              <span className="flex items-center gap-1.5">
                <PlusIcon size={14} />
                New bot
              </span>
            </HaloButton>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
              {loaded.bots.map((candidate) => (
                <BotRow
                  key={candidate.id}
                  active={candidate.id === bot?.id}
                  bot={candidate}
                  onSelect={() => {
                    setSelected(candidate.id)
                  }}
                />
              ))}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            {bot === undefined ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
                <BotIcon animate loop size={32} />
                <p>No bots yet. A bot can watch your agents, prompt them and browse for you.</p>
              </div>
            ) : (
              <ChatPane
                key={`${place}-${String(bot.id)}`}
                bot={bot}
                place={place}
                providers={loaded.providers}
                onDelete={() => {
                  setConfirmer({
                    open: true,
                    confirmation: {
                      title: `Delete ${bot.spec.name}?`,
                      detail: "Its conversation, memory, workspace and screen are removed. This cannot be undone.",
                      action: "Delete",
                      run: async () => {
                        await deleteBot(place, bot.id)
                        setSelected(null)
                        reload()
                      },
                    },
                  })
                }}
                onEdit={() => {
                  setEditor({ open: true, bot })
                }}
              />
            )}
          </div>
        </div>
      )}
      {place === undefined || loaded?.providers == null ? null : (
        <BotDialog
          editing={editor.bot}
          open={editor.open}
          place={place}
          providers={loaded.providers}
          onOpenChange={(open) => {
            setEditor((previous) => ({ ...previous, open }))
          }}
          onSaved={(saved) => {
            setEditor((previous) => ({ ...previous, open: false }))
            setSelected(saved.id)
            reload()
          }}
        />
      )}
      <ConfirmDialog
        confirmation={confirmer.confirmation}
        open={confirmer.open}
        onOpenChange={(open) => {
          setConfirmer((previous) => ({ ...previous, open }))
        }}
      />
    </section>
  )
}
