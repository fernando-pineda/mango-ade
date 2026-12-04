import { FormSection, ThemeToggle } from "rift-ds"

import { COLOR_MODE_STORAGE_KEY, DEFAULT_COLOR_MODE } from "@/lib/color-mode"

export function AppearanceSection() {
  return (
    <FormSection description="Pick light, dark, or follow the system." title="Appearance">
      <ThemeToggle aria-label="Color mode" defaultValue={DEFAULT_COLOR_MODE} storageKey={COLOR_MODE_STORAGE_KEY} />
    </FormSection>
  )
}
