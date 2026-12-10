import {
  RiArrowDownSLine,
  RiDeleteBinLine,
  RiFullscreenLine,
  RiPencilLine,
  RiRefreshLine,
  RiSettings3Line,
  RiStackLine,
  type RemixiconComponentType,
} from "@remixicon/react"

import { Button } from "@/components/base/buttons/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/base/dropdown-menu/dropdown-menu"
import { cx } from "@/utils/cx"

export type BotHeaderMenuHandlers = {
  onOpenTasks: () => void
  onOpenScreen?: () => void
  onRefreshSession?: () => void
  onEditBot: () => void
  onDeleteBot: () => void
}

type PrimaryActionKey = "onOpenTasks" | "onOpenScreen" | "onRefreshSession" | "onEditBot"

type PrimaryAction = {
  id: string
  label: string
  description: string
  icon: RemixiconComponentType
  handlerKey: PrimaryActionKey
}

const PRIMARY_ACTIONS: readonly PrimaryAction[] = [
  {
    id: "scheduled-tasks",
    label: "Scheduled tasks",
    description: "Prompts the agent runs on a schedule",
    icon: RiStackLine,
    handlerKey: "onOpenTasks",
  },
  {
    id: "view-screen",
    label: "View screen",
    description: "Inspect live agent display",
    icon: RiFullscreenLine,
    handlerKey: "onOpenScreen",
  },
  {
    id: "refresh-session",
    label: "Refresh session",
    description: "Fresh session after this reply, workers kept",
    icon: RiRefreshLine,
    handlerKey: "onRefreshSession",
  },
  {
    id: "edit-bot",
    label: "Edit agent",
    description: "Name, provider, folder & parameters",
    icon: RiPencilLine,
    handlerKey: "onEditBot",
  },
]

export function BotHeaderMenuItems({
  disabled = false,
  tone = "desktop",
  onOpenTasks,
  onOpenScreen,
  onRefreshSession,
  onEditBot,
  onDeleteBot,
}: BotHeaderMenuHandlers & {
  disabled?: boolean
  tone?: "desktop" | "mobile"
}) {
  const handlers: Record<PrimaryActionKey, (() => void) | undefined> = {
    onOpenTasks,
    onOpenScreen,
    onRefreshSession,
    onEditBot,
  }
  const mobile = tone === "mobile"

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-3 py-1.5 text-caption-1-medium text-text-secondary">
          Agent actions
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="mx-1.5 my-1" />
        {PRIMARY_ACTIONS.map((action) => {
          const handler = handlers[action.handlerKey]
          if (handler === undefined) return null
          const Icon = action.icon
          return (
            <DropdownMenuItem
              key={action.id}
              className={cx(
                "items-center gap-2.5 rounded-xl px-2.5",
                mobile ? "min-h-11 py-2.5" : "py-2",
              )}
              data-bot-action={action.id}
              disabled={disabled}
              onClick={handler}
            >
              <Icon className="text-text-secondary" size={15} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-body-2-medium text-text-primary">{action.label}</span>
                <span className="text-caption-1-regular text-text-secondary">{action.description}</span>
              </div>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>
      <DropdownMenuSeparator className="mx-1.5 my-1" />
      <DropdownMenuItem
        className={cx(
          "items-center gap-2.5 rounded-xl px-2.5 focus:bg-notification-error-background data-highlighted:bg-notification-error-background",
          mobile ? "min-h-11 py-2.5" : "py-2",
        )}
        data-bot-action="delete-bot"
        disabled={disabled}
        variant="destructive"
        onClick={onDeleteBot}
      >
        <RiDeleteBinLine size={15} />
        <span className="text-body-2-medium">Delete agent</span>
      </DropdownMenuItem>
    </>
  )
}

export function BotHeaderMenu({
  defaultOpen,
  disabled = false,
  open,
  tone = "desktop",
  onOpenChange,
  onOpenTasks,
  onOpenScreen,
  onRefreshSession,
  onEditBot,
  onDeleteBot,
}: BotHeaderMenuHandlers & {
  defaultOpen?: boolean
  disabled?: boolean
  open?: boolean
  tone?: "desktop" | "mobile"
  onOpenChange?: (open: boolean) => void
}) {
  const mobile = tone === "mobile"

  return (
    <DropdownMenu defaultOpen={defaultOpen} disabled={disabled} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            aria-label="Agent actions"
            className={cx("group/actions px-2.5 aria-expanded:bg-background-tertiary-default", mobile && "h-9")}
            data-bot-actions-trigger=""
            disabled={disabled}
            variant="secondary"
            size="small"
          />
        }
      >
        <span className="flex items-center gap-1.5">
          <RiSettings3Line className="text-foreground-icon-secondary" size={16} />
          Actions
          <RiArrowDownSLine
            className="text-foreground-icon-secondary transition-transform duration-150 group-aria-expanded/actions:rotate-180"
            size={16}
          />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={cx("w-64 p-1.5", mobile && "max-w-[calc(100vw-24px)]")}
        data-bot-actions-menu=""
        side="bottom"
        sideOffset={8}
      >
        <BotHeaderMenuItems
          disabled={disabled}
          tone={tone}
          onDeleteBot={onDeleteBot}
          onEditBot={onEditBot}
          onOpenScreen={onOpenScreen}
          onOpenTasks={onOpenTasks}
          onRefreshSession={onRefreshSession}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
