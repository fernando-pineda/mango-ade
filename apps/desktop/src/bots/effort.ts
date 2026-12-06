import type { Effort } from "./ipc"

export function effortLabel(efforts: readonly Effort[], effort: string | null): string | null {
  if (effort === null) return null
  return efforts.find((option) => option.id === effort)?.name ?? effort
}
