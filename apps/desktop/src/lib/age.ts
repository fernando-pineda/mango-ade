const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function age(lastActivityMs: number, now: number): string {
  const elapsed = Math.max(0, now - lastActivityMs)
  if (elapsed < MINUTE) return "<1m"
  if (elapsed < HOUR) return `${String(Math.floor(elapsed / MINUTE))}m`
  if (elapsed < DAY) return `${String(Math.floor(elapsed / HOUR))}h`
  return `${String(Math.floor(elapsed / DAY))}d`
}
