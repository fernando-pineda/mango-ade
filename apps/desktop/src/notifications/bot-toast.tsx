import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { BotStatusAvatar, type AvatarState } from "@/bots/bot-avatar"
import { CloseButton } from "@/components/base/buttons/close-button"
import { cx } from "@/utils/cx"

import {
  botToastsStore,
  dismissBotToast,
  openBotFromNotification,
  pauseBotToastTimer,
  resumeBotToastTimer,
  type BotNotificationKind,
} from "./bot-notifications"

const KIND_BADGE: Record<BotNotificationKind, string> = { done: "Done", failed: "Failed" }

const KIND_AVATAR: Record<BotNotificationKind, AvatarState> = { done: "done", failed: "blocked" }

export function BotNotificationToasts({ className }: { className?: string }) {
  const toasts = botToastsStore.use((current) => current)
  const reduceMotion = useReducedMotion() ?? false

  return (
    <div className={cx("pointer-events-none flex flex-col gap-2", className)} data-bot-toasts="">
      <AnimatePresence initial={false}>
        {toasts.map((item) => {
          return (
            <motion.div
              key={item.id}
              animate={{ opacity: 1, y: 0 }}
              aria-live="polite"
              className="pointer-events-auto"
              data-bot-toast={`${item.place}:${String(item.bot)}`}
              data-bot-toast-kind={item.kind}
              exit={{ opacity: 0, y: 10 }}
              initial={{ opacity: 0, y: 10 }}
              role="status"
              transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: "easeOut" }}
              onMouseEnter={() => {
                pauseBotToastTimer(item.id)
              }}
              onMouseLeave={() => {
                resumeBotToastTimer(item.id)
              }}
            >
              <div className="relative flex items-start gap-3 rounded-2xl border border-border-button-default bg-background-primary-default p-3 pe-10 shadow-dropdown transition-colors hover:border-border-button-hover">
                <button
                  aria-label={`Open ${item.botName} (${item.headline})`}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  type="button"
                  onClick={() => {
                    openBotFromNotification(item.place, item.bot)
                  }}
                >
                  <BotStatusAvatar avatar={item.avatar} className="mt-0.5" size={28} state={KIND_AVATAR[item.kind]} stillWhenIdle />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      <span className="truncate text-body-medium text-text-primary">{item.botName}</span>
                      <span className="shrink-0 text-caption-1-regular text-text-tertiary">{item.placeLabel}</span>
                      <span className="ms-auto shrink-0 text-caption-1-medium text-text-secondary">{KIND_BADGE[item.kind]}</span>
                    </span>
                    <span className="line-clamp-2 text-body-2-regular text-text-secondary">
                      {item.detail ? `${item.headline}: ${item.detail}` : item.headline}
                    </span>
                  </span>
                </button>
                <CloseButton
                  aria-label="Dismiss notification"
                  className="absolute end-3 top-3"
                  size="xs"
                  onClick={(event) => {
                    event.stopPropagation()
                    dismissBotToast(item.id)
                  }}
                />
              </div>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}