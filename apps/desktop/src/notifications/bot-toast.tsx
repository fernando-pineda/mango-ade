import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { BotStatusAvatar } from "@/bots/bot-avatar"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { cn } from "@/lib/utils"

import {
  botToastsStore,
  dismissBotToast,
  openBotFromNotification,
  pauseBotToastTimer,
  resumeBotToastTimer,
  type BotNotificationKind,
} from "./bot-notifications"

const KIND_BADGE: Record<BotNotificationKind, { label: string; className: string }> = {
  finished: { label: "Finished", className: "text-muted-foreground" },
  report: { label: "Report", className: "text-sky-400" },
  failed: { label: "Failed", className: "text-destructive" },
}

export function BotNotificationToasts({ className }: { className?: string }) {
  const toasts = botToastsStore.use((current) => current)
  const reduceMotion = useReducedMotion() ?? false

  return (
    <div className={cn("pointer-events-none flex flex-col gap-2", className)} data-bot-toasts="">
      <AnimatePresence initial={false}>
        {toasts.map((item) => {
          const badge = KIND_BADGE[item.kind]
          const isAlert = item.kind === "failed"
          return (
            <motion.div
              key={item.id}
              animate={{ opacity: 1, y: 0 }}
              aria-live={isAlert ? "assertive" : "polite"}
              className="pointer-events-auto"
              data-bot-toast={`${item.place}:${String(item.bot)}`}
              data-bot-toast-kind={item.kind}
              exit={{ opacity: 0, y: 10 }}
              initial={{ opacity: 0, y: 10 }}
              role={isAlert ? "alert" : "status"}
              transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: "easeOut" }}
              onMouseEnter={() => {
                pauseBotToastTimer(item.id)
              }}
              onMouseLeave={() => {
                resumeBotToastTimer(item.id)
              }}
            >
              <Item
                className={cn(
                  "flex-nowrap items-start gap-3 rounded-2xl border-border/90 bg-card/90 p-3 shadow-[0_1px_0_rgba(255,255,255,0.1)_inset,0_1px_2px_rgba(0,0,0,0.04),0_4px_14px_rgba(0,0,0,0.05)] backdrop-blur-xl backdrop-saturate-150 transition-colors hover:border-foreground/25 hover:bg-card/95 dark:border-border dark:shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_1px_2px_rgba(0,0,0,0.35),0_4px_20px_rgba(0,0,0,0.35)]",
                  isAlert && "border-destructive/45 hover:border-destructive/70",
                )}
                variant="outline"
              >
                <button
                  aria-label={`Open ${item.botName} (${item.headline})`}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  type="button"
                  onClick={() => {
                    openBotFromNotification(item.place, item.bot)
                  }}
                >
                  <BotStatusAvatar
                    avatar={item.avatar}
                    className="mt-0.5"
                    size={28}
                    state={isAlert ? "blocked" : "idle"}
                    stillWhenIdle
                  />
                  <ItemContent className="min-w-0 gap-0.5">
                    <ItemTitle className="w-full min-w-0 gap-1.5 text-[13px] leading-snug font-medium">
                      <span className="truncate text-foreground">{item.botName}</span>
                      <span className="shrink-0 text-[11px] font-normal text-muted-foreground">{item.placeLabel}</span>
                      <span className={cn("ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-medium", badge.className)}>
                        {isAlert ? <TriangleAlertIcon size={12} /> : null}
                        {badge.label}
                      </span>
                    </ItemTitle>
                    <ItemDescription className="line-clamp-2 text-[12px] leading-snug text-muted-foreground">
                      {item.detail ? `${item.headline} — ${item.detail}` : item.headline}
                    </ItemDescription>
                  </ItemContent>
                </button>
                <ItemActions className="-mt-1 -mr-1 shrink-0">
                  <Button
                    aria-label="Dismiss notification"
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                    onClick={(event) => {
                      event.stopPropagation()
                      dismissBotToast(item.id)
                    }}
                  >
                    <XIcon size={14} />
                  </Button>
                </ItemActions>
              </Item>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}