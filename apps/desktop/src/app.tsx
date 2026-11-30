import { lazy, Suspense, useEffect, useState } from "react"

import { CloseDialog } from "@/dialogs/close-dialog"
import { DisplayViewer } from "@/display/display-viewer"
import { FilesScreen } from "@/files/files-screen"
import { NewAgentDialog } from "@/dialogs/new-agent-dialog"
import { ModsFooter } from "@/mods/footer"
import { QuickReplyDialog } from "@/notifications/quick-reply-dialog"
import { CommandPalette } from "@/palette/command-palette"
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

const OWNER = { kind: "owner" } as const

const BotsScreen = lazy(() => import("@/bots/bots-screen").then((module) => ({ default: module.BotsScreen })))

export function App() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [newAgentOpen, setNewAgentOpen] = useState(false)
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
      <AgentsSidebar onNewAgent={openNewAgent} />
      <main className="flex min-w-0 flex-1 flex-col">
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
          {view === "browser" ? <DisplayViewer browser target={OWNER} /> : null}
          {view === "files" ? <FilesScreen /> : null}
          {view === "bots" ? (
            <Suspense fallback={null}>
              <BotsScreen />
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
      <NewAgentDialog open={newAgentOpen} onOpenChange={setNewAgentOpen} />
      <CloseDialog />
      <QuickReplyDialog />
      <TimelineDialog />
    </div>
  )
}
