import { ThemeToggle } from "rift-ds"

import { COLOR_MODE_STORAGE_KEY, DEFAULT_COLOR_MODE } from "@/lib/color-mode"

import { SectionTitle } from "./section"

export function AppearanceSection() {
  return (
    <>
      <SectionTitle detail="Pick light, dark, or follow the system." title="Appearance" />
      <ThemeToggle aria-label="Color mode" defaultValue={DEFAULT_COLOR_MODE} storageKey={COLOR_MODE_STORAGE_KEY} />
    </>
  )
}
