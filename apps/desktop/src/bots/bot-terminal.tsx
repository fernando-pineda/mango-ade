import { useState } from "react"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import type { PlaceId } from "@/lib/ipc"
import { placesStore, sessionKey, type SessionEntry } from "@/state/places"

import { ComposioDialog } from "./composio-dialog"
import { effortLabel } from "./effort"
import type { BotHeaderMenuHandlers } from "./header-menu"
import { HistoryDialog } from "./history-dialog"
import { botTerminal, refreshBot, type Bot, type Provider } from "./ipc"
import { ScreenDialog } from "./screen-dialog"
import { botDeletionStore, botEditorStore, refreshBots } from "./store"
import { TasksDialog } from "./tasks-dialog"

type Panel = "screen" | "composio" | "tasks" | "history"

export function botSubtitle(bot: Bot, providers: readonly Provider[] | null): string {
  const provider = providers?.find((candidate) => candidate.id === bot.spec.provider)
  return [provider?.label ?? bot.spec.provider, effortLabel(provider?.efforts ?? [], bot.spec.effort)]
    .filter((part): part is string => part !== null)
    .join(" · ")
}

export function useBotTerminal(place: PlaceId, terminal: number | null): SessionEntry | undefined {
  const entry = placesStore.use((state) => (terminal === null ? undefined : state.sessions.get(sessionKey(place, terminal))))
  return entry?.session.running === false ? undefined : entry
}

function openTerminal(place: PlaceId, bot: number, open: typeof botTerminal): Promise<void> {
  return open(place, bot).then(() => refreshBots(place))
}

export function useBotPanels(place: PlaceId, bot: Bot) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const editing = botEditorStore.use((current) => current !== null)
  const deleting = botDeletionStore.use((current) => current !== null)
  const opener = (next: Panel) => () => {
    setPanel(next)
  }
  const onOpenChange = (open: boolean) => {
    if (!open) setPanel(null)
  }
  const handlers: BotHeaderMenuHandlers = {
    onOpenConnectMcps: opener("composio"),
    onOpenTasks: opener("tasks"),
    onOpenScreen: opener("screen"),
    onOpenHistory: opener("history"),
    onEditBot: () => {
      botEditorStore.set({ place, bot })
    },
    onRefreshSession: () => {
      setRefreshing(true)
      setFailure(null)
      openTerminal(place, bot.id, refreshBot)
        .then(
          () => {
            setFailure(null)
          },
          (error: unknown) => {
            setFailure(`Could not refresh: ${String(error)}`)
          },
        )
        .finally(() => {
          setRefreshing(false)
        })
    },
    refreshing,
    onDeleteBot: () => {
      botDeletionStore.set({ place, bot })
    },
  }
  const dialogs = (
    <>
      <ScreenDialog bot={bot} open={panel === "screen"} place={place} onOpenChange={onOpenChange} />
      <ComposioDialog bot={bot} open={panel === "composio"} place={place} onOpenChange={onOpenChange} />
      <TasksDialog bot={bot} open={panel === "tasks"} place={place} onOpenChange={onOpenChange} />
      <HistoryDialog bot={bot} open={panel === "history"} place={place} onOpenChange={onOpenChange} />
    </>
  )
  return { handlers, dialogs, failure, covered: panel !== null || editing || deleting }
}

export function BotTerminalStart({ place, bot, disabled = false }: { place: PlaceId; bot: Bot; disabled?: boolean }) {
  const [starting, setStarting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  return (
    <Empty className="h-full" data-bot-terminal="none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TerminalIcon size={20} />
        </EmptyMedia>
        <EmptyTitle>No terminal yet</EmptyTitle>
        <EmptyDescription>{failure ?? `Start ${bot.spec.name}'s terminal to work with it.`}</EmptyDescription>
      </EmptyHeader>
      <Button
        aria-busy={starting || undefined}
        disabled={disabled || starting}
        type="button"
        onClick={() => {
          setStarting(true)
          setFailure(null)
          openTerminal(place, bot.id, botTerminal)
            .catch((error: unknown) => {
              setFailure(`Could not start: ${String(error)}`)
            })
            .finally(() => {
              setStarting(false)
            })
        }}
      >
        {starting ? "Starting…" : "Start terminal"}
      </Button>
    </Empty>
  )
}
