import type { ComponentType } from "react"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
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

export type BotHeaderMenuHandlers = {
  onOpenConnectMcps: () => void
  onOpenTasks: () => void
  onEditBot: () => void
  onDeleteBot: () => void
}

type PrimaryAction = {
  id: string
  label: string
  description: string
  icon: ComponentType<{ className?: string; size?: number }>
  handlerKey: keyof Omit<BotHeaderMenuHandlers, "onDeleteBot">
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
    id: "automate-tasks",
    label: "Automate tasks",
    description: "Scheduled workflows",
    icon: LayersIcon,
    handlerKey: "onOpenTasks",
  },
  {
    id: "edit-bot",
    label: "Edit bot",
    description: "Name, model & instructions",
    icon: PencilIcon,
    handlerKey: "onEditBot",
  },
]

export function BotHeaderMenuItems({
  onOpenConnectMcps,
  onOpenTasks,
  onEditBot,
  onDeleteBot,
}: BotHeaderMenuHandlers) {
  const handlers = { onOpenConnectMcps, onOpenTasks, onEditBot }

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
          Bot actions
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="mx-1.5 my-1 bg-white/[0.08]" />
        {PRIMARY_ACTIONS.map((action) => {
          const Icon = action.icon
          return (
            <DropdownMenuItem
              key={action.id}
              className="items-center gap-2.5 rounded-xl px-2.5 py-2 focus:bg-white/[0.08] data-highlighted:bg-white/[0.08]"
              data-bot-action={action.id}
              onClick={handlers[action.handlerKey]}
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
        className="items-center gap-2.5 rounded-xl px-2.5 py-2 focus:bg-destructive/15 data-highlighted:bg-destructive/15"
        data-bot-action="delete-bot"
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
  open,
  onOpenChange,
  onOpenConnectMcps,
  onOpenTasks,
  onEditBot,
  onDeleteBot,
}: BotHeaderMenuHandlers & {
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <DropdownMenu defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Bot actions"
            className="group/actions h-8 gap-1.5 rounded-full border-white/[0.1] bg-white/[0.04] px-3 text-[13px] font-medium text-foreground/90 hover:bg-white/[0.08] hover:text-foreground aria-expanded:bg-white/[0.1]"
            data-bot-actions-trigger=""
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
        className="w-64 rounded-2xl border border-white/[0.1] bg-[#25262a] p-1.5 shadow-2xl"
        data-bot-actions-menu=""
        side="bottom"
        sideOffset={8}
      >
        <BotHeaderMenuItems
          onDeleteBot={onDeleteBot}
          onEditBot={onEditBot}
          onOpenConnectMcps={onOpenConnectMcps}
          onOpenTasks={onOpenTasks}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
