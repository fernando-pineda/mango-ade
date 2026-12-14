import { lazy, Suspense, useEffect, useState } from "react"

import { IS_MOBILE } from "@/lib/platform"
import { IS_LIVE_HUD } from "@/live-control/window"
import { MobileApp } from "@/mobile/mobile-app"

import { BotDialogs } from "@/bots/bot-dialogs"
import { botWorkerStore } from "@/bots/store"
import { CloseDialog } from "@/dialogs/close-dialog"
import { NewSessionDialog } from "@/dialogs/new-session-dialog"
import { newTerminalStore } from "@/state/new-session"
import { ModsFooter } from "@/mods/footer"
import { QuickReplyDialog } from "@/notifications/quick-reply-dialog"
import { CommandPalette } from "@/palette/command-palette"
import { DaemonStartupBanner } from "@/components/daemon-startup-banner"
import { ConnectionBanner } from "@/shell/connection-banner"
import { ZoomToast } from "@/shell/zoom-toast"
import { installShortcuts } from "@/install-shortcuts"
import { AgentsSidebar } from "@/sidebar/agents-sidebar"
import { closeSettings, viewStore, workspaceViewStore } from "@/state/view"
import { ShownTab, useShownTab } from "@/tabs/shown-tab"
import { AgentTabStrip } from "@/tabs/tab-strip"
import { TaskDialog } from "@/tasks/task-dialog"
import { TasksView } from "@/tasks/tasks-view"
import { TerminalArea } from "@/terminal/terminal-area"
import { TimelineDialog } from "@/timeline/timeline-dialog"
import { VaultScreen } from "@/vault/vault-screen"
import { SettingsModal } from "@/settings/settings-modal"

const BotView = lazy(() => import("@/bots/bot-view").then((module) => ({ default: module.BotView })))
const AppsView = lazy(() => import("@/apps/apps-view"))
const DesignWorkspace = lazy(() => import("@/design/design-workspace"))
const LiveControlView = lazy(() => import("@/live-control/live-control-view"))
const LiveControlHud = lazy(() => import("@/live-control/hud"))

function DesktopApp() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const newTerminal = newTerminalStore.use((current) => current)
  const workerRequest = botWorkerStore.use((current) => current)
  const settingsOpen = viewStore.use((current) => current === "settings")
  const view = workspaceViewStore.use((current) => current)
  const shownTab = useShownTab()

  useEffect(
    () =>
      installShortcuts(() => {
        setPaletteOpen(true)
      }),
    [],
  )

  return (
    <div className="flex h-full gap-3 bg-background-full p-3" data-tauri-drag-region>
      <AgentsSidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-3xl border border-separator-border bg-background-secondary-default">
        <DaemonStartupBanner />
        <div className="min-h-0 flex-1">
          <div className={view === "terminals" ? "flex h-full flex-col" : "hidden"}>
            <AgentTabStrip />
            <div className="relative min-h-0 flex-1">
              <div className={shownTab ? "hidden" : "size-full"}>
                <TerminalArea />
              </div>
              {view === "terminals" ? <ShownTab /> : null}
            </div>
          </div>
          {view === "bots" ? (
            <Suspense fallback={null}>
              <BotView />
            </Suspense>
          ) : null}
          {view === "tasks" ? <TasksView /> : null}
          {view === "apps" ? (
            <Suspense fallback={null}>
              <AppsView />
            </Suspense>
          ) : null}
          {view === "design" ? (
            <Suspense fallback={null}>
              <DesignWorkspace />
            </Suspense>
          ) : null}
          {view === "live-control" ? (
            <Suspense fallback={null}>
              <LiveControlView />
            </Suspense>
          ) : null}
          {view === "vault" ? <VaultScreen /> : null}
        </div>
        <ModsFooter />
      </main>
      <ConnectionBanner />
      <ZoomToast />
      <SettingsModal open={settingsOpen} onClose={closeSettings} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <NewSessionDialog
        open={newTerminal || workerRequest !== null}
        worker={workerRequest === null ? null : { place: workerRequest.place, bot: workerRequest.bot.id }}
        onOpenChange={(open) => {
          if (open) return
          newTerminalStore.set(false)
          botWorkerStore.set(null)
        }}
      />
      <CloseDialog />
      <BotDialogs />
      <TaskDialog />
      <QuickReplyDialog />
      <TimelineDialog />
    </div>
  )
}

export function App() {
  if (IS_LIVE_HUD) {
    return (
      <Suspense fallback={null}>
        <LiveControlHud />
      </Suspense>
    )
  }
  return IS_MOBILE ? <MobileApp /> : <DesktopApp />
}
