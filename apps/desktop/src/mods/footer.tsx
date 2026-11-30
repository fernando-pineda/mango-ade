import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { settingsSectionStore, viewStore } from "@/state/view"

import { modsStore } from "./store"
import { Zone } from "./zone"

export function ModsFooter() {
  const footer = modsStore.use((state) => state.footer)
  const usage = modsStore.use((state) => state.usage)
  const failed = modsStore.use((state) => state.failed)
  const userFilled = modsStore.use((state) => state.mods.some((mod) => mod.origin === "user" && mod.contributions.footer))
  if (usage.length === 0 && failed === 0 && !userFilled) return null
  return (
    <footer className="flex h-7 shrink-0 items-center gap-2 border-t px-2 text-[11px] tabular-nums" data-footer="">
      {failed > 0 ? (
        <button
          className="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-amber-400 transition-colors duration-100 hover:bg-accent/60"
          data-mods-failed={failed}
          type="button"
          onClick={() => {
            settingsSectionStore.set("mods")
            viewStore.set("settings")
          }}
        >
          <TriangleAlertIcon animateOnHover size={12} />
          {failed === 1 ? "1 mod failed" : `${String(failed)} mods failed`}
        </button>
      ) : null}
      <div className="h-full min-w-0 flex-1">
        <Zone fillers={footer} props={{ providers: usage }} />
      </div>
    </footer>
  )
}
