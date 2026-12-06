import type { ComponentType } from "react"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { FileTextIcon } from "@/components/animate-ui/icons/file-text"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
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
  onOpenConnectMcps: () => void
  onOpenTasks: () => void
  onOpenScreen?: () => void
  onOpenHistory: () => void
  onEditBot: () => void
  onRefreshSession?: () => void
  refreshing?: boolean
  onDeleteBot: () => void
}

type PrimaryActionKey = "onOpenConnectMcps" | "onOpenTasks" | "onOpenScreen" | "onOpenHistory" | "onEditBot" | "onRefreshSession"

type PrimaryAction = {
  id: string
  label: string
  description: string
  icon: ComponentType<{ className?: string; size?: number }>
  handlerKey: PrimaryActionKey
}

const PRIMARY_ACTIONS: readonly PrimaryAction[] = [
  {
    id: "connect-mcps",
    label: "Connect MCPs",
    description: "Manage tool integrations",
    icon: BlocksIcon,
    handlerKey: "onOpenConnectMcps",
  },
  {
    id: "scheduled-tasks",
    label: "Scheduled tasks",
    description: "Prompts the bot runs on a schedule",
    icon: LayersIcon,
    handlerKey: "onOpenTasks",
  },
  {
    id: "view-screen",
    label: "View screen",
    description: "Inspect live bot display",
    icon: MaximizeIcon,
    handlerKey: "onOpenScreen",
  },
  {
    id: "history",
    label: "History",
    description: "Earlier messages",
    icon: FileTextIcon,
    handlerKey: "onOpenHistory",
  },
  {
    id: "edit-bot",
    label: "Edit bot",
    description: "Name, effort & instructions",
    icon: PencilIcon,
    handlerKey: "onEditBot",
  },
  {
    id: "refresh-session",
    label: "Refresh session",
    description: "Restart the terminal with fresh rules & tools",
    icon: RefreshCwIcon,
    handlerKey: "onRefreshSession",
  },
]

export function BotHeaderMenuItems({
  disabled = false,
  tone = "desktop",
  onOpenConnectMcps,
  onOpenTasks,
  onOpenScreen,
  onOpenHistory,
  onEditBot,
  onRefreshSession,
  refreshing = false,
  onDeleteBot,
}: BotHeaderMenuHandlers & {
  disabled?: boolean
  tone?: "desktop" | "mobile"
}) {
  const handlers: Record<PrimaryActionKey, (() => void) | undefined> = {
    onOpenConnectMcps,
    onOpenTasks,
    onOpenScreen,
    onOpenHistory,
    onEditBot,
    onRefreshSession,
  }
  const mobile = tone === "mobile"

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
          Bot actions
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
              disabled={disabled || (refreshing && action.handlerKey === "onRefreshSession")}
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
        <span className="text-[13px] font-medium">Delete bot</span>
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
  onOpenConnectMcps,
  onOpenTasks,
  onOpenScreen,
  onOpenHistory,
  onEditBot,
  onRefreshSession,
  refreshing,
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
            aria-label="Bot actions"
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
          onOpenConnectMcps={onOpenConnectMcps}
          onOpenHistory={onOpenHistory}
          onOpenScreen={onOpenScreen}
          onOpenTasks={onOpenTasks}
          onRefreshSession={onRefreshSession}
          refreshing={refreshing}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
