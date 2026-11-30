import { useEffect, useState } from "react"

import { DashboardScreen } from "@/dashboard/dashboard-screen"
import { NewAgentDialog } from "@/dialogs/new-agent-dialog"
import { CommandPalette } from "@/palette/command-palette"
import { ConnectionBanner } from "@/shell/connection-banner"
import { ZoomToast } from "@/shell/zoom-toast"
import { installShortcuts } from "@/install-shortcuts"
import { AgentsSidebar } from "@/sidebar/agents-sidebar"
import { viewStore } from "@/state/view"
import { TerminalArea } from "@/terminal/terminal-area"
import { VaultScreen } from "@/vault/vault-screen"
import { SettingsScreen } from "@/settings/settings-screen"

export function App() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [newAgentOpen, setNewAgentOpen] = useState(false)
  const view = viewStore.use((current) => current)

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
      <main className="min-w-0 flex-1">
        <div className={view === "terminals" ? "h-full" : "hidden"}>
          <TerminalArea />
        </div>
        {view === "dashboard" ? <DashboardScreen /> : null}
        {view === "vault" ? <VaultScreen /> : null}
        {view === "settings" ? <SettingsScreen /> : null}
      </main>
      <ConnectionBanner />
      <ZoomToast />
      <CommandPalette open={paletteOpen} onNewAgent={openNewAgent} onOpenChange={setPaletteOpen} />
      <NewAgentDialog open={newAgentOpen} onOpenChange={setNewAgentOpen} />
    </div>
  )
}
