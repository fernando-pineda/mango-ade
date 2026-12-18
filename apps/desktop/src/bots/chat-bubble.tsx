import { RiCloseLine, RiReplyLine } from "@remixicon/react"
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"

import { ActionButton } from "@/components/application/agent-chat/agent-chat-message"
import { Button } from "@/components/base/buttons/button"
import { useNow } from "@/lib/clock"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { cx } from "@/utils/cx"

import { BotAvatar } from "./bot-avatar"
import { dayLabel, formatMessageMoment, formatMessageTime } from "./chat-time"
import type { ReplyTarget } from "./ipc"
import { botsStore } from "./store"

const HIGHLIGHT_MS = 1400
const SWIPE_DEADZONE_PX = 8
const SWIPE_MAX_PX = 64
const SWIPE_TRIGGER_PX = 52
const SWIPE_RESISTANCE = 0.6

export const INCOMING_BUBBLE =
  "min-w-0 rounded-2xl rounded-bl-[4px] border border-separator-border bg-background-primary-default px-3.5 py-2.5 shadow-card"

export const OUTGOING_BUBBLE =
  "min-w-0 rounded-2xl rounded-br-[4px] border border-border-default bg-background-tertiary-default px-3.5 py-2.5 shadow-card"

const highlightedStore = createStore<number | null>(null)

export function highlightMessage(id: number): void {
  highlightedStore.set(id)
  setTimeout(() => {
    if (highlightedStore.get() === id) highlightedStore.set(null)
  }, HIGHLIGHT_MS)
}

export function scrollToMessage(id: number): void {
  const element = document.querySelector<HTMLElement>(`[data-message-id="${String(id)}"]`)
  if (element === null) return
  element.scrollIntoView({ behavior: "smooth", block: "center" })
  highlightMessage(id)
}

export const QuoteJumpContext = createContext<(id: number) => void>(scrollToMessage)

export function MessageAnchor({ id, children }: { id: number | undefined; children: ReactNode }) {
  const highlighted = highlightedStore.use((current) => id !== undefined && current === id)
  return (
    <div
      className={cx("min-w-0 rounded-2xl transition-colors duration-500", highlighted && "bg-background-tertiary-default")}
      data-highlighted={highlighted ? "true" : undefined}
      data-message-id={id}
    >
      {children}
    </div>
  )
}

export function DatePill({ sentAtMs }: { sentAtMs: number }) {
  const now = useNow()
  return (
    <div className="flex justify-center" data-date-divider="">
      <span className="rounded-full bg-background-tertiary-default px-3 py-1 text-caption-1-medium text-text-secondary shadow-xs">
        {dayLabel(sentAtMs, now)}
      </span>
    </div>
  )
}

export function BubbleTime({ sentAtMs, reserve = false }: { sentAtMs?: number; reserve?: boolean }) {
  if (sentAtMs !== undefined && sentAtMs > 0) {
    return (
      <time
        className="self-end text-[11px] leading-4 text-text-tertiary tabular-nums"
        dateTime={new Date(sentAtMs).toISOString()}
        data-bubble-time=""
        title={formatMessageMoment(sentAtMs)}
      >
        {formatMessageTime(sentAtMs)}
      </time>
    )
  }
  return reserve ? (
    <span aria-hidden className="invisible self-end text-[11px] leading-4 tabular-nums">
      00:00 AM
    </span>
  ) : null
}

function plainExcerpt(excerpt: string): string {
  return excerpt.replace(/(\*\*|__|~~|`)/g, "")
}

function QuoteAuthor({ place, target }: { place: PlaceId; target: ReplyTarget }) {
  const bot = botsStore.use((current) =>
    target.bot === undefined ? undefined : current.get(place)?.bots.find((listed) => listed.bot.id === target.bot)?.bot,
  )
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {bot === undefined ? null : <BotAvatar avatar={bot.spec.avatar} size={16} still />}
      <span className="min-w-0 truncate text-caption-1-medium text-text-primary">{target.author}</span>
    </span>
  )
}

export function QuotedReply({ fit = false, place, reply }: { fit?: boolean; place: PlaceId; reply: ReplyTarget }) {
  const jump = useContext(QuoteJumpContext)
  const excerpt = plainExcerpt(reply.excerpt)
  return (
    <button
      className={cx(
        "flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg border border-separator-border bg-background-secondary-default px-2.5 py-1.5 text-start",
        fit ? "w-fit max-w-full" : "w-full",
      )}
      data-quoted-reply={reply.messageId}
      title={excerpt}
      type="button"
      onClick={() => {
        jump(reply.messageId)
      }}
    >
      <QuoteAuthor place={place} target={reply} />
      <span className={cx("line-clamp-2 min-w-0 overflow-hidden text-caption-1-regular text-text-secondary [overflow-wrap:anywhere]", fit ? "max-w-full" : "w-full")}>
        {excerpt}
      </span>
    </button>
  )
}

export function MessageActions({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100"
      data-message-actions=""
    >
      {children}
    </div>
  )
}

export function ReplyButton({ onReply }: { onReply: () => void }) {
  return (
    <ActionButton label="Reply" onClick={onReply}>
      <RiReplyLine aria-hidden className="size-4" data-reply-icon="" />
    </ActionButton>
  )
}

export function ReplyPreview({ place, target, className, onCancel }: { place: PlaceId; target: ReplyTarget; className?: string; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onCancel()
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
    }
  }, [onCancel])
  return (
    <div
      className={cx("flex min-w-0 items-center gap-2 rounded-2xl border border-separator-border bg-background-primary-default p-1.5 shadow-xs", className)}
      data-reply-preview=""
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-2">
        <QuoteAuthor place={place} target={target} />
        <span className="truncate text-caption-1-regular text-text-secondary">{plainExcerpt(target.excerpt)}</span>
      </div>
      <Button iconOnly aria-label="Cancel reply" data-reply-cancel="" leadingIcon={RiCloseLine} size="xs" variant="quiet" onClick={onCancel} />
    </div>
  )
}

type Swipe = { x: number; y: number; axis: "pending" | "horizontal" | "vertical" }

function pulled(dx: number): number {
  return Math.min(SWIPE_MAX_PX, Math.max(0, dx * SWIPE_RESISTANCE))
}

export function SwipeToReply({ onReply, children }: { onReply: (() => void) | undefined; children: ReactNode }) {
  const [offset, setOffset] = useState(0)
  const [active, setActive] = useState(false)
  const swipe = useRef<Swipe | null>(null)
  if (onReply === undefined) return children
  const end = () => {
    swipe.current = null
    setActive(false)
    setOffset(0)
  }
  return (
    <div
      className="relative touch-pan-y"
      data-swipe-reply=""
      onPointerCancel={end}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return
        swipe.current = { x: event.clientX, y: event.clientY, axis: "pending" }
      }}
      onPointerMove={(event) => {
        const current = swipe.current
        if (current === null) return
        const dx = event.clientX - current.x
        const dy = event.clientY - current.y
        if (current.axis === "pending") {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_DEADZONE_PX) return
          current.axis = dx > 0 && Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical"
          setActive(current.axis === "horizontal")
        }
        if (current.axis === "horizontal") setOffset(pulled(dx))
      }}
      onPointerUp={(event) => {
        const current = swipe.current
        const replied = current?.axis === "horizontal" && pulled(event.clientX - current.x) >= SWIPE_TRIGGER_PX
        end()
        if (replied) onReply()
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute start-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-background-tertiary-default text-foreground-icon-secondary"
        data-swipe-icon=""
        style={{ opacity: Math.min(1, offset / SWIPE_TRIGGER_PX), transform: `translateY(-50%) scale(${String(0.6 + 0.4 * Math.min(1, offset / SWIPE_TRIGGER_PX))})` }}
      >
        <RiReplyLine size={16} />
      </span>
      <div style={{ transform: `translateX(${String(offset)}px)`, transition: active ? "none" : "transform 160ms ease-out" }}>{children}</div>
    </div>
  )
}
