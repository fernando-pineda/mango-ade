import type { Effort } from "./ipc"

export const DEFAULT_EFFORT = "__provider_default__"

export type EffortChoice = { value: string; label: string; description: string }

const EFFORT_DESCRIPTIONS: Record<string, string> = {
  [DEFAULT_EFFORT]: "Balanced default",
  auto: "Balanced default",
  off: "No extended thinking",
  none: "No extended thinking",
  minimal: "Quickest responses",
  fast: "Quickest responses",
  low: "Fast and efficient",
  medium: "Balanced depth",
  balanced: "Balanced depth",
  high: "Extra thorough",
  max: "Maximum reasoning depth",
  xhigh: "Maximum reasoning depth",
  "extra high": "Maximum reasoning depth",
}

export function effortDescription(value: string, label: string): string {
  return (
    EFFORT_DESCRIPTIONS[value.toLowerCase()] ??
    EFFORT_DESCRIPTIONS[label.toLowerCase()] ??
    "Custom thinking level"
  )
}

export function effortChoices(efforts: readonly Effort[], current: string | null): EffortChoice[] {
  const items: EffortChoice[] = [
    { value: DEFAULT_EFFORT, label: "Default", description: effortDescription(DEFAULT_EFFORT, "Default") },
    ...efforts.map((option) => ({
      value: option.id,
      label: option.name,
      description: effortDescription(option.id, option.name),
    })),
  ]
  if (current !== null && !efforts.some((option) => option.id === current)) {
    items.push({ value: current, label: current, description: effortDescription(current, current) })
  }
  return items
}

export function effortLabel(efforts: readonly Effort[], effort: string | null): string | null {
  if (effort === null) return null
  return efforts.find((option) => option.id === effort)?.name ?? effort
}
