import { useEffect, useState } from "react"

import type { PlaceId } from "@/lib/ipc"
import { useDocumentVisible } from "@/lib/visibility"
import { dismissBotToastsForBot } from "@/notifications/bot-notifications"

import { showChatError } from "./chat-store"
import { effortLabel } from "./effort"
import type { BotHeaderMenuHandlers } from "./header-menu"
import { refreshBot, type Bot, type Provider } from "./ipc"
import { ScreenDialog } from "./screen-dialog"
import { botActivityStore, botDeletionStore, botEditorStore, botKey, markBotViewed } from "./store"
import { TasksDialog } from "./tasks-dialog"

type Panel = "screen" | "tasks"

export function botSubtitle(bot: Bot, providers: readonly Provider[] | null): string {
  const provider = providers?.find((candidate) => candidate.id === bot.spec.provider)
  return [provider?.label ?? bot.spec.provider, effortLabel(provider?.efforts ?? [], bot.spec.effort)]
    .filter((part): part is string => part !== null)
    .join(" · ")
}

export function useBotViewed(place: PlaceId, bot: number): void {
  const visible = useDocumentVisible()
  const activityMs = botActivityStore.use((current) => current[botKey(place, bot)] ?? 0)
  useEffect(() => {
    if (!visible) return
    markBotViewed(place, bot)
    dismissBotToastsForBot(place, bot)
  }, [visible, place, bot, activityMs])
  useEffect(
    () => () => {
      if (document.visibilityState !== "hidden") markBotViewed(place, bot)
    },
    [place, bot],
  )
}

export function useBotPanels(place: PlaceId, bot: Bot) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const editing = botEditorStore.use((current) => current !== null)
  const deleting = botDeletionStore.use((current) => current !== null)
  const opener = (next: Panel) => () => {
    setPanel(next)
  }
  const onOpenChange = (open: boolean) => {
    if (!open) setPanel(null)
  }
  const openScreen = opener("screen")
  const handlers: BotHeaderMenuHandlers = {
    onOpenTasks: opener("tasks"),
    onOpenScreen: openScreen,
    onRefreshSession: () => {
      refreshBot(place, bot.id).catch((failure: unknown) => {
        showChatError(place, bot.id, `Could not refresh the session: ${String(failure)}`)
      })
    },
    onEditBot: () => {
      botEditorStore.set({ place, bot })
    },
    onDeleteBot: () => {
      botDeletionStore.set({ place, bot })
    },
  }
  const dialogs = (
    <>
      <ScreenDialog bot={bot} open={panel === "screen"} place={place} onOpenChange={onOpenChange} />
      <TasksDialog bot={bot} open={panel === "tasks"} place={place} onOpenChange={onOpenChange} />
    </>
  )
  return { handlers, dialogs, openScreen, screenOpen: panel === "screen", covered: panel !== null || editing || deleting }
}
