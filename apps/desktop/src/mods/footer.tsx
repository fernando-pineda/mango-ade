import { RiAlertLine } from "@remixicon/react"
import { settingsSectionStore, viewStore } from "@/state/view"

import { modsStore } from "./store"
import { Zone } from "./zone"

export function ModsFooter() {
  const footer = modsStore.use((state) => state.footer)
  const usage = modsStore.use((state) => state.usage)
  const failed = modsStore.use((state) => state.failed)
  const configError = modsStore.use((state) => state.configError)
  const userFilled = modsStore.use((state) => state.mods.some((mod) => mod.origin === "user" && mod.contributions.footer))
  const problem = failed > 0 ? (failed === 1 ? "1 mod failed" : `${String(failed)} mods failed`) : configError ? "Mods error" : null
  if (usage.length === 0 && problem === null && !userFilled) return null
  return (
    <footer className="flex h-8 shrink-0 items-center gap-2 border-t border-separator-border px-3 text-caption-1-regular text-text-secondary tabular-nums" data-footer="">
      {problem ? (
        <button
          className="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-status-yellow-text transition-colors duration-100 hover:bg-background-tertiary-default"
          data-mods-problem=""
          type="button"
          onClick={() => {
            settingsSectionStore.set("mods")
            viewStore.set("settings")
          }}
        >
          <RiAlertLine size={12} />
          {problem}
        </button>
      ) : null}
      <div className="h-full min-w-0 flex-1">
        <Zone fillers={footer} props={{ providers: usage }} />
      </div>
    </footer>
  )
}
