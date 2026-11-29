import { useEffect, useState } from "react"

import { NewAgentDialog } from "@/dialogs/new-agent-dialog"
import { CommandPalette } from "@/palette/command-palette"
import { ConnectionBanner } from "@/shell/connection-banner"
import { installShortcuts } from "@/install-shortcuts"
import { AgentsSidebar } from "@/sidebar/agents-sidebar"
import { TerminalArea } from "@/terminal/terminal-area"

export function App() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [newAgentOpen, setNewAgentOpen] = useState(false)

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
        <TerminalArea />
      </main>
      <ConnectionBanner />
      <CommandPalette open={paletteOpen} onNewAgent={openNewAgent} onOpenChange={setPaletteOpen} />
      <NewAgentDialog open={newAgentOpen} onOpenChange={setNewAgentOpen} />
    </div>
  )
}
