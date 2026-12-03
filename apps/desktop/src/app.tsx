import { lazy, Suspense, useEffect, useState } from "react"

import { IS_MOBILE } from "@/lib/platform"
import { MobileApp } from "@/mobile/mobile-app"

import { BotDialogs } from "@/bots/bot-dialogs"
import { CallOverlay } from "@/bots/call-overlay"
import { startCallEvents } from "@/bots/calls-store"
import { botWorkerStore } from "@/bots/store"
import { report } from "@/lib/report"
import { CloseDialog } from "@/dialogs/close-dialog"
import { FilesScreen } from "@/files/files-screen"
import { NewAgentDialog } from "@/dialogs/new-agent-dialog"
import { ModsFooter } from "@/mods/footer"
import { QuickReplyDialog } from "@/notifications/quick-reply-dialog"
import { CommandPalette } from "@/palette/command-palette"
import { DaemonStartupBanner } from "@/components/daemon-startup-banner"
import { ConnectionBanner } from "@/shell/connection-banner"
import { ZoomToast } from "@/shell/zoom-toast"
import { installShortcuts } from "@/install-shortcuts"
import { AgentsSidebar } from "@/sidebar/agents-sidebar"
import { viewStore } from "@/state/view"
import { ShownTab, useShownTab } from "@/tabs/shown-tab"
import { AgentTabStrip } from "@/tabs/tab-strip"
import { TerminalArea } from "@/terminal/terminal-area"
import { TimelineDialog } from "@/timeline/timeline-dialog"
import { VaultScreen } from "@/vault/vault-screen"
import { SettingsScreen } from "@/settings/settings-screen"

const BotView = lazy(() => import("@/bots/bot-view").then((module) => ({ default: module.BotView })))

function DesktopApp() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [newAgentOpen, setNewAgentOpen] = useState(false)
  const workerRequest = botWorkerStore.use((current) => current)
  const view = viewStore.use((current) => current)
  const shownTab = useShownTab()

  useEffect(
    () =>
      installShortcuts(() => {
        setPaletteOpen(true)
      }),
    [],
  )

  const openNewAgent = () => {
    setNewAgentOpen(true)
  }

  return (
    <div className="flex h-full">
      <AgentsSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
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
          {view === "files" ? <FilesScreen /> : null}
          {view === "bots" ? (
            <Suspense fallback={null}>
              <BotView />
            </Suspense>
          ) : null}
          {view === "vault" ? <VaultScreen /> : null}
          {view === "settings" ? <SettingsScreen /> : null}
        </div>
        <ModsFooter />
      </main>
      <ConnectionBanner />
      <ZoomToast />
      <CommandPalette open={paletteOpen} onNewAgent={openNewAgent} onOpenChange={setPaletteOpen} />
      <NewAgentDialog
        open={newAgentOpen || workerRequest !== null}
        worker={workerRequest === null ? null : { place: workerRequest.place, bot: workerRequest.bot.id }}
        onOpenChange={(open) => {
          if (open) return
          setNewAgentOpen(false)
          botWorkerStore.set(null)
        }}
      />
      <CloseDialog />
      <BotDialogs />
      <CallOverlay />
      <QuickReplyDialog />
      <TimelineDialog />
    </div>
  )
}

export function App() {
  useEffect(() => {
    let cleanup: (() => void) | null = null
    let active = true
    void startCallEvents()
      .then((stop) => {
        if (active) cleanup = stop
        else stop()
      })
      .catch(report)
    return () => {
      active = false
      cleanup?.()
    }
  }, [])
  return IS_MOBILE ? <MobileApp /> : <DesktopApp />
}
