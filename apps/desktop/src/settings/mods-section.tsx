import type { LoadedMod } from "@/mods/loader"
import { modsStore } from "@/mods/store"
import { cn } from "@/lib/utils"

import { Panel, SectionTitle } from "./section"

export function ModsList({ mods, configError }: { mods: readonly LoadedMod[]; configError: string | null }) {
  return (
    <>
      {configError ? (
        <Panel data-mods-config-error="">
          <p className="text-destructive">{configError}</p>
        </Panel>
      ) : null}
      {mods.map((mod) => (
        <Panel key={`${mod.origin}:${mod.name}`} data-mod={mod.name} data-mod-state={mod.error === null ? "loaded" : "failed"}>
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">{mod.name}</span>
            <span className={cn("text-[12px]", mod.error === null ? "text-muted-foreground" : "text-destructive")}>
              {mod.error === null ? "Loaded" : "Failed"}
            </span>
          </div>
          <span className="truncate text-[12px] text-muted-foreground">{mod.location}</span>
          {mod.error === null ? null : <p className="text-[12px] break-words text-destructive">{mod.error}</p>}
        </Panel>
      ))}
    </>
  )
}

export function ModsSection() {
  const mods = modsStore.use((state) => state.mods)
  const configError = modsStore.use((state) => state.configError)
  const folder = modsStore.use((state) => state.folder)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail={`Built-in mods and the mods in ${folder || "the mods folder"}, reloaded when a file is saved.`} title="Mods" />
      <ModsList configError={configError} mods={mods} />
    </div>
  )
}
