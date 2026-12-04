import { Button, Icon, Text } from "rift-ds"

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
    <footer className="flex h-7 shrink-0 items-center gap-2 border-t px-2 text-[11px] tabular-nums" data-footer="">
      {problem ? (
        <Button
          data-mods-problem=""
          iconLeft={
            <Text as="span" className="flex" tone="warning">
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
      <div className="h-full min-w-0 flex-1">
        <Zone fillers={footer} props={{ providers: usage }} />
      </div>
    </footer>
  )
}
