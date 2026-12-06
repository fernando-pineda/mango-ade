import type { ComponentType } from "react"

import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { SettingsIcon } from "@/components/animate-ui/icons/settings"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

export type BotHeaderMenuHandlers = {
  onOpenTasks: () => void
  onOpenScreen?: () => void
  onEditBot: () => void
  onDeleteBot: () => void
}

type PrimaryActionKey = "onOpenTasks" | "onOpenScreen" | "onEditBot"

type PrimaryAction = {
  id: string
  label: string
  description: string
  icon: ComponentType<{ className?: string; size?: number }>
  handlerKey: PrimaryActionKey
}

const PRIMARY_ACTIONS: readonly PrimaryAction[] = [
  {
    id: "scheduled-tasks",
    label: "Scheduled tasks",
    description: "Prompts the agent runs on a schedule",
    icon: LayersIcon,
    handlerKey: "onOpenTasks",
  },
  {
    id: "view-screen",
    label: "View screen",
    description: "Inspect live agent display",
    icon: MaximizeIcon,
    handlerKey: "onOpenScreen",
  },
  {
    id: "edit-bot",
    label: "Edit agent",
    description: "Name, provider, folder & parameters",
    icon: PencilIcon,
    handlerKey: "onEditBot",
  },
]

export function BotHeaderMenuItems({
  disabled = false,
  tone = "desktop",
  onOpenTasks,
  onOpenScreen,
  onEditBot,
  onDeleteBot,
}: BotHeaderMenuHandlers & {
  disabled?: boolean
  tone?: "desktop" | "mobile"
}) {
  const handlers: Record<PrimaryActionKey, (() => void) | undefined> = {
    onOpenTasks,
    onOpenScreen,
    onEditBot,
  }
  const mobile = tone === "mobile"

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
          Agent actions
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="mx-1.5 my-1 bg-white/[0.08]" />
        {PRIMARY_ACTIONS.map((action) => {
          const handler = handlers[action.handlerKey]
          if (handler === undefined) return null
          const Icon = action.icon
          return (
            <DropdownMenuItem
              key={action.id}
              className={cn(
                "items-center gap-2.5 rounded-xl px-2.5 focus:bg-white/[0.08] data-highlighted:bg-white/[0.08]",
                mobile ? "min-h-11 py-2.5" : "py-2",
              )}
              data-bot-action={action.id}
              disabled={disabled}
              onClick={handler}
            >
              <Icon className="text-muted-foreground" size={15} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium text-foreground">{action.label}</span>
                <span className="text-[11.5px] leading-snug text-muted-foreground">{action.description}</span>
              </div>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>
      <DropdownMenuSeparator className="mx-1.5 my-1 bg-white/[0.08]" />
      <DropdownMenuItem
        className={cn(
          "items-center gap-2.5 rounded-xl px-2.5 focus:bg-destructive/15 data-highlighted:bg-destructive/15",
          mobile ? "min-h-11 py-2.5" : "py-2",
        )}
        data-bot-action="delete-bot"
        disabled={disabled}
        variant="destructive"
        onClick={onDeleteBot}
      >
        <Trash2Icon size={15} />
        <span className="text-[13px] font-medium">Delete agent</span>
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
            className={cn(
              "group/actions gap-1.5 rounded-full font-medium",
              mobile
                ? "h-9 border-white/[0.12] bg-white/[0.06] px-3 text-[12.5px] text-white/95 hover:bg-white/[0.1] hover:text-white active:bg-white/[0.14] aria-expanded:bg-white/[0.14]"
                : "h-8 border-white/[0.1] bg-white/[0.04] px-3 text-[13px] text-foreground/90 hover:bg-white/[0.08] hover:text-foreground aria-expanded:bg-white/[0.1]",
            )}
            data-bot-actions-trigger=""
            disabled={disabled}
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <SettingsIcon animateOnHover size={14} />
        <span>Actions</span>
        <ChevronDownIcon
          className="text-muted-foreground transition-transform duration-150 group-aria-expanded/actions:rotate-180"
          size={14}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={cn(
          "w-64 rounded-2xl border p-1.5 shadow-2xl",
          mobile
            ? "max-w-[calc(100vw-24px)] border-white/[0.12] bg-[#16161a]"
            : "border-white/[0.1] bg-[#25262a]",
        )}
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
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
