import { useEffect, useState } from "react"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { PlaceId } from "@/lib/ipc"

import { botHistory, type Bot, type StoredMessage } from "./ipc"

type Loaded = { messages: StoredMessage[]; error: string | null }

const ROLE_LABEL: Record<StoredMessage["role"], string> = { user: "You", assistant: "Bot", system: "System" }

function sender(message: StoredMessage, bot: Bot): string {
  if (message.from !== null) return message.from
  return message.role === "assistant" ? bot.spec.name : ROLE_LABEL[message.role]
}

function HistoryList({ place, bot }: { place: PlaceId; bot: Bot }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    let cancelled = false
    botHistory(place, bot.id).then(
      (messages) => {
        if (!cancelled) setLoaded({ messages, error: null })
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ messages: [], error: String(error) })
      },
    )
    return () => {
      cancelled = true
    }
  }, [place, bot.id])

  if (loaded === null) return <p className="text-muted-foreground">Loading…</p>
  if (loaded.error !== null) {
    return (
      <p className="break-words text-destructive" role="alert">
        {loaded.error}
      </p>
    )
  }
  if (loaded.messages.length === 0) return <p className="text-muted-foreground">No messages yet.</p>
  return (
    <ol className="max-h-[min(60vh,calc(var(--mobile-vv-height,100vh)-8rem))] overflow-y-auto">
      {loaded.messages.map((message, index) => (
        <li key={index} className="flex flex-col gap-1 border-b border-border/50 py-2.5" data-history-role={message.role}>
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">{sender(message, bot)}</span>
            <time className="whitespace-nowrap tabular-nums" dateTime={new Date(message.sentAtMs).toISOString()}>
              {new Date(message.sentAtMs).toLocaleString()}
            </time>
          </div>
          <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{message.text}</p>
        </li>
      ))}
    </ol>
  )
}

export function HistoryDialog({
  open,
  place,
  bot,
  onOpenChange,
}: {
  open: boolean
  place: PlaceId
  bot: Bot
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[720px] p-5" data-dialog="bot-history">
        <DialogTitle className="mb-3 text-[15px] font-medium break-words">History of {bot.spec.name}</DialogTitle>
        {open ? <HistoryList bot={bot} place={place} /> : null}
      </DialogContent>
    </Dialog>
  )
}
