const UNITS = ["B", "KB", "MB", "GB", "TB"]

const MODIFIED = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

export function formatSize(bytes: number): string {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toFixed(digits)} ${UNITS[unit] ?? "B"}`
}

export function formatModified(modifiedMs: number): string {
  return MODIFIED.format(modifiedMs)
}
