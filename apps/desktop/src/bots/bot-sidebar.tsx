import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import {
  RiDeleteBinLine,
  RiEraserLine,
  RiFullscreenLine,
  RiLayoutRightLine,
  RiStackLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useId, type ReactNode, type Ref } from "react"

import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { BotBrowserPip } from "./bot-browser-pip"
import { BotForm } from "./bot-dialog"
import type { BotPanelHandlers } from "./bot-panels"
import type { Bot, Provider } from "./ipc"
import { refreshBots } from "./store"

const SIDEBAR_WIDTH = 380
const PANEL_ID = "bot-sidebar-panel"
const EASE = [0.22, 1, 0.36, 1] as const

type ActionKey = "onOpenTasks" | "onClearSession"

const ACTIONS: readonly { id: string; label: string; description: string; icon: RemixiconComponentType; handlerKey: ActionKey }[] = [
  {
    id: "scheduled-tasks",
    label: "Scheduled tasks",
    description: "Prompts the agent runs on a schedule",
    icon: RiStackLine,
    handlerKey: "onOpenTasks",
  },
  {
    id: "clear-session",
    label: "Clear session",
    description: "Fresh session after this reply with no earlier chat, workers kept",
    icon: RiEraserLine,
    handlerKey: "onClearSession",
  },
]

export function BotSidebarToggle({
  open,
  disabled = false,
  className,
  ref,
  onToggle,
}: {
  open: boolean
  disabled?: boolean
  className?: string
  ref?: Ref<HTMLButtonElement>
  onToggle: () => void
}) {
  return (
    <Button
      ref={ref}
      aria-controls={open ? PANEL_ID : undefined}
      aria-expanded={open}
      aria-label="Agent panel"
      className={cx("aria-expanded:bg-background-tertiary-default", className)}
      data-bot-actions-trigger=""
      disabled={disabled}
      iconOnly
      leadingIcon={RiLayoutRightLine}
      size="small"
      variant="secondary"
      onClick={onToggle}
    />
  )
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2 border-b border-separator-border py-4 last:border-b-0" data-bot-sidebar-section={id}>
      <h3 className="text-caption-1-medium text-text-secondary" id={heading}>
        {title}
      </h3>
      {children}
    </section>
  )
}

export function BotSidebarPanel({
  place,
  bot,
  providers,
  providersError,
  canBrowse,
  handlers,
  onClose,
}: {
  place: PlaceId
  bot: Bot
  providers: readonly Provider[] | null
  providersError: string | null
  canBrowse: boolean
  handlers: BotPanelHandlers
  onClose: () => void
}) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background-full" data-bot-sidebar="">
      <header className="flex shrink-0 items-center gap-2 px-4 pt-3">
        <h2 className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{bot.spec.name}</h2>
        <CloseButton aria-label="Close agent panel" size="sm" onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-4">
        <Section id="edit" title="Edit agent">
          {providers === null ? (
            providersError === null ? (
              <p className="text-body-regular text-text-secondary">Loading…</p>
            ) : (
              <p className="break-words text-body-regular text-text-destructive" role="alert">
                {providersError}
              </p>
            )
          ) : (
            <BotForm
              key={`${place}-${String(bot.id)}`}
              editing={bot}
              place={place}
              providers={providers}
              variant="panel"
              onSaved={() => {
                void refreshBots(place)
              }}
            />
          )}
        </Section>
        <Section id="browser" title="Browser">
          <BotBrowserPip bot={bot.id} className="w-full" paused={!canBrowse} place={place} onOpen={handlers.onOpenScreen} />
          <Button className="w-full" leadingIcon={RiFullscreenLine} size="small" variant="secondary" onClick={handlers.onOpenScreen}>
            Open full screen
          </Button>
        </Section>
        <Section id="actions" title="Actions">
          {ACTIONS.map((action) => {
            const Icon = action.icon
            return (
              <button
                key={action.id}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-start outline-none transition-colors hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                data-bot-action={action.id}
                type="button"
                onClick={handlers[action.handlerKey]}
              >
                <Icon aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-body-2-medium text-text-primary">{action.label}</span>
                  <span className="text-caption-1-regular text-text-secondary">{action.description}</span>
                </span>
              </button>
            )
          })}
          <Button className="mt-2 w-full" data-bot-action="delete-bot" leadingIcon={RiDeleteBinLine} size="small" variant="danger" onClick={handlers.onDeleteBot}>
            Delete agent
          </Button>
        </Section>
      </div>
    </div>
  )
}

export function BotSidebarRail({
  open,
  label = "Agent panel",
  id = PANEL_ID,
  children,
}: {
  open: boolean
  label?: string
  id?: string
  children: ReactNode
}) {
  const reduced = useReducedMotion()
  const transition = { duration: reduced ? 0 : 0.36, ease: EASE }
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.aside
          key={id}
          animate={{ width: SIDEBAR_WIDTH }}
          aria-label={label}
          className="min-h-0 shrink-0 overflow-hidden border-s border-separator-border"
          id={id}
          exit={{ width: 0 }}
          initial={{ width: 0 }}
          transition={transition}
        >
          <motion.div
            animate={{ opacity: 1, x: 0 }}
            className="h-full"
            exit={{ opacity: 0, x: 20 }}
            initial={{ opacity: 0, x: 20 }}
            style={{ width: SIDEBAR_WIDTH }}
            transition={transition}
          >
            {children}
          </motion.div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}

export function BotSidebarSheet({
  open,
  covered,
  label = "Agent panel",
  id = PANEL_ID,
  onOpenChange,
  children,
}: {
  open: boolean
  covered: boolean
  label?: string
  id?: string
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next, details) => {
        if (!next && covered && details.reason === "escape-key") {
          details.cancel()
          return
        }
        onOpenChange(next)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-100 bg-black/50 transition-opacity duration-300 ease-out data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <DialogPrimitive.Popup
          aria-label={label}
          className="mobile-safe-top mobile-safe-bottom fixed inset-y-0 end-0 z-100 flex h-dvh w-full max-w-[420px] flex-col bg-background-full outline-none transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full"
          data-bot-sidebar-sheet={id}
          id={id}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
