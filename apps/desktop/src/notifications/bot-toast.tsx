import { Badge, Button, Toast } from "rift-ds"

import { BotStatusAvatar } from "@/bots/bot-avatar"
import { cn } from "@/lib/utils"

import {
  botToastsStore,
  dismissBotToast,
  openBotFromNotification,
  pauseBotToastTimer,
  resumeBotToastTimer,
  type BotNotificationKind,
} from "./bot-notifications"

const KIND_BADGE: Record<BotNotificationKind, { label: string; variant: "neutral" | "info" | "error" }> = {
  finished: { label: "Finished", variant: "neutral" },
  report: { label: "Report", variant: "info" },
  failed: { label: "Failed", variant: "error" },
}

export function BotNotificationToasts({ className }: { className?: string }) {
  const toasts = botToastsStore.use((current) => current)

  return (
    <div className={cn("pointer-events-none flex flex-col gap-2", className)} data-bot-toasts="">
      {toasts.map((item) => {
        const badge = KIND_BADGE[item.kind]
        const isAlert = item.kind === "failed"
        return (
          <div
            key={item.id}
            aria-live={isAlert ? "assertive" : undefined}
            className="pointer-events-auto"
            data-bot-toast={`${item.place}:${String(item.bot)}`}
            data-bot-toast-kind={item.kind}
            role={isAlert ? "alert" : undefined}
            onMouseEnter={() => {
              pauseBotToastTimer(item.id)
            }}
            onMouseLeave={() => {
              resumeBotToastTimer(item.id)
            }}
          >
            <Toast
              action={
                <div className="flex items-center gap-2">
                  <Badge label={badge.label} variant={badge.variant} />
                  <Button
                    aria-label={`Open ${item.botName} (${item.headline})`}
                    label="Open"
                    size="compact"
                    variant="secondary"
                    onClick={() => {
                      openBotFromNotification(item.place, item.bot)
                    }}
                  />
                </div>
              }
              className="w-full max-w-none min-w-0"
              description={item.detail ? `${item.headline} — ${item.detail}` : item.headline}
              dismissLabel="Dismiss notification"
              icon={
                <BotStatusAvatar avatar={item.avatar} size={28} state={isAlert ? "blocked" : "idle"} stillWhenIdle />
              }
              title={`${item.botName} · ${item.placeLabel}`}
              variant={isAlert ? "error" : "neutral"}
              onDismiss={() => {
                dismissBotToast(item.id)
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
