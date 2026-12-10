import { RiContrast2Line } from "@remixicon/react"

import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { themeStore, type Theme } from "@/state/theme"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const THEMES = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
] as const satisfies readonly { id: Theme; label: string }[]

export function AppearanceSection() {
  const theme = themeStore.use((current) => current)
  return (
    <div data-settings-page="appearance">
      <SectionTitle detail="Choose how Mango looks on this device." title="Appearance" />
      <SettingsGroup title="Theme">
        <SettingsRow detail="System follows your device setting." icon={<RiContrast2Line size={18} />} title="Color mode">
          <SegmentedControl
            aria-label="Color mode"
            data-theme-picker=""
            selectedKeys={[theme]}
            onSelectionChange={(keys) => {
              const picked = THEMES.find((choice) => keys.has(choice.id))
              if (picked) themeStore.set(picked.id)
            }}
          >
            {THEMES.map((choice) => (
              <SegmentedControlItem key={choice.id} id={choice.id}>
                {choice.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
