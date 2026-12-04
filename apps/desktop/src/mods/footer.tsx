import { Button, Icon, Text } from "rift-ds"

import { settingsSectionStore, viewStore } from "@/state/view"

import { modsStore } from "./store"
import { Zone } from "./zone"
import "./mods.css"

export function ModsFooter() {
  const footer = modsStore.use((state) => state.footer)
  const usage = modsStore.use((state) => state.usage)
  const failed = modsStore.use((state) => state.failed)
  const configError = modsStore.use((state) => state.configError)
  const userFilled = modsStore.use((state) => state.mods.some((mod) => mod.origin === "user" && mod.contributions.footer))
  const problem = failed > 0 ? (failed === 1 ? "1 mod failed" : `${String(failed)} mods failed`) : configError ? "Mods error" : null
  if (usage.length === 0 && problem === null && !userFilled) return null
  return (
    <footer className="mods-footer" data-footer="">
      {problem ? (
        <Button
          data-mods-problem=""
          iconLeft={
            <Text as="span" className="mods-footer-icon" tone="warning">
              <Icon name="warning" size="500" tone="inherit" />
            </Text>
          }
          label={problem}
          size="compact"
          variant="tertiary"
          onClick={() => {
            settingsSectionStore.set("mods")
            viewStore.set("settings")
          }}
        />
      ) : null}
      <div className="mods-footer-zone">
        <Zone fillers={footer} props={{ providers: usage }} />
      </div>
    </footer>
  )
}
