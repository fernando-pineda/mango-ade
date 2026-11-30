import type { Effort } from "./ipc"

export const DEFAULT_EFFORT = "__provider_default__"

export type EffortChoice = { value: string; label: string }

export function effortChoices(efforts: readonly Effort[], current: string | null): EffortChoice[] {
  const items: EffortChoice[] = [
    { value: DEFAULT_EFFORT, label: "Default" },
    ...efforts.map((option) => ({ value: option.id, label: option.name })),
  ]
  if (current !== null && !efforts.some((option) => option.id === current)) {
    items.push({ value: current, label: current })
  }
  return items
}

export function effortLabel(efforts: readonly Effort[], effort: string | null): string | null {
  if (effort === null) return null
  return efforts.find((option) => option.id === effort)?.name ?? effort
}
