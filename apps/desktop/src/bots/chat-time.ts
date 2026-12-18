import type { MessageDto } from "./ipc"

const DAY_MS = 86_400_000

function dayStart(ms: number): number {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export function formatMessageTime(ms: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(ms)
}

export function formatMessageMoment(ms: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ms)
}

export function dayLabel(ms: number, now: number, locale?: string): string {
  const today = dayStart(now)
  const day = dayStart(ms)
  if (day === today) return "Today"
  if (Math.round((today - day) / DAY_MS) === 1) return "Yesterday"
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(locale, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" }).format(ms)
}

export function dayDividers(messages: readonly Pick<MessageDto, "sentAtMs">[]): ReadonlySet<number> {
  const dividers = new Set<number>()
  let previous = 0
  messages.forEach((message, index) => {
    if (message.sentAtMs <= 0) return
    if (previous === 0 || dayStart(previous) !== dayStart(message.sentAtMs)) dividers.add(index)
    previous = message.sentAtMs
  })
  return dividers
}
