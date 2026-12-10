import { RiAlertLine, RiApps2Line } from "@remixicon/react"
import { Chip } from "@/components/base/badges/chip"
import type { LoadedMod } from "@/mods/loader"
import { modsStore } from "@/mods/store"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const ORIGIN_TITLE: Record<LoadedMod["origin"], string> = {
  bundled: "Built-in",
  user: "Mods folder",
}

function ModRow({ mod }: { mod: LoadedMod }) {
  return (
    <SettingsRow
      data-mod={mod.name}
      data-mod-state={mod.error === null ? "loaded" : "failed"}
      detail={
        <>
          {mod.location}
          {mod.error === null ? null : <span className="block text-text-destructive">{mod.error}</span>}
        </>
      }
      icon={<RiApps2Line size={16} />}
      title={mod.name}
    >
      {mod.error === null ? (
        <Chip color="lime" variant="caption">
          Loaded
        </Chip>
      ) : (
        <Chip color="rose" variant="caption">
          Failed
        </Chip>
      )}
    </SettingsRow>
  )
}

export function ModsList({ mods, configError }: { mods: readonly LoadedMod[]; configError: string | null }) {
  return (
    <>
      {configError ? (
        <SettingsGroup title="Configuration">
          <SettingsRow
            data-mods-config-error=""
            detail={<span className="text-text-destructive">{configError}</span>}
            icon={<RiAlertLine size={16} />}
            title="Could not read the mods"
          />
        </SettingsGroup>
      ) : null}
      {(["bundled", "user"] as const).map((origin) => {
        const listed = mods.filter((mod) => mod.origin === origin)
        return listed.length === 0 ? null : (
          <SettingsGroup key={origin} title={ORIGIN_TITLE[origin]}>
            {listed.map((mod) => (
              <ModRow key={`${mod.origin}:${mod.name}`} mod={mod} />
            ))}
          </SettingsGroup>
        )
      })}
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
