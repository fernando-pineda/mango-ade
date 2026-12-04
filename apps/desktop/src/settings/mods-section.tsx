import { Badge, Text } from "rift-ds"

import type { LoadedMod } from "@/mods/loader"
import { modsStore } from "@/mods/store"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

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
          {mod.error === null ? null : (
            <Text as="span" className="settings-block" tier="caption" tone="error">
              {mod.error}
            </Text>
          )}
        </>
      }
      icon="extension"
      title={mod.name}
    >
      {mod.error === null ? <Badge label="Loaded" variant="neutral" /> : <Badge label="Failed" variant="error" />}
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
            detail={
              <Text as="span" tier="caption" tone="error">
                {configError}
              </Text>
            }
            icon="warning"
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
    <div className="settings-section">
      <SectionTitle detail={`Built-in mods and the mods in ${folder || "the mods folder"}, reloaded when a file is saved.`} title="Mods" />
      <ModsList configError={configError} mods={mods} />
    </div>
  )
}
