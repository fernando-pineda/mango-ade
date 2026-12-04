import { Button, DropdownMenu, type DropdownMenuEntry } from "rift-ds"

export type BotHeaderMenuHandlers = {
  onOpenConnectMcps: () => void
  onOpenTasks: () => void
  onOpenScreen?: () => void
  onEditBot: () => void
  onDeleteBot: () => void
}

type PrimaryActionKey = "onOpenConnectMcps" | "onOpenTasks" | "onOpenScreen" | "onEditBot"

const PRIMARY_ACTIONS: readonly { label: string; description: string; icon: string; handlerKey: PrimaryActionKey }[] = [
  { label: "Connect MCPs", description: "Manage tool integrations", icon: "extension", handlerKey: "onOpenConnectMcps" },
  { label: "Automate tasks", description: "Scheduled workflows", icon: "stacks", handlerKey: "onOpenTasks" },
  { label: "View screen", description: "Inspect live bot display", icon: "fullscreen", handlerKey: "onOpenScreen" },
  { label: "Edit bot", description: "Name, model & instructions", icon: "edit", handlerKey: "onEditBot" },
]

export function botHeaderMenuItems(handlers: BotHeaderMenuHandlers, disabled = false): DropdownMenuEntry[] {
  return [
    {
      type: "group",
      label: "Bot actions",
      items: PRIMARY_ACTIONS.flatMap((action) => {
        const handler = handlers[action.handlerKey]
        return handler === undefined
          ? []
          : [{ label: action.label, description: action.description, icon: action.icon, disabled, onClick: handler }]
      }),
    },
    { type: "separator" },
    { label: "Delete bot", icon: "delete", destructive: true, disabled, onClick: handlers.onDeleteBot },
  ]
}

export function BotHeaderMenu({
  defaultOpen,
  disabled = false,
  open,
  tone = "desktop",
  onOpenChange,
  ...handlers
}: BotHeaderMenuHandlers & {
  defaultOpen?: boolean
  disabled?: boolean
  open?: boolean
  tone?: "desktop" | "mobile"
  onOpenChange?: (open: boolean) => void
}) {
  const size = tone === "mobile" ? "default" : "compact"
  return (
    <DropdownMenu
      align="end"
      data-bot-actions-menu=""
      defaultOpen={defaultOpen}
      items={botHeaderMenuItems(handlers, disabled)}
      open={open}
      size={size}
      trigger={
        <Button
          aria-label="Bot actions"
          data-bot-actions-trigger=""
          disabled={disabled}
          iconLeft="settings"
          iconRight="expand_more"
          label="Actions"
          size={size}
          variant="secondary"
        />
      }
      onOpenChange={onOpenChange}
    />
  )
}
