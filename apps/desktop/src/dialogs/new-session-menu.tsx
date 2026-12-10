import { RiTerminalBoxLine } from "@remixicon/react"
import type { ReactElement, ReactNode } from "react"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { cx } from "@/utils/cx"
import { newTerminalStore } from "@/state/new-session"

export function NewSessionMenu({
  trigger,
  triggerContent,
  align = "end",
  contentClassName,
  itemClassName,
  disabled = false,
  extra,
  onSelect,
}: {
  trigger: ReactElement
  triggerContent: ReactNode
  align?: "start" | "center" | "end"
  contentClassName?: string
  itemClassName?: string
  disabled?: boolean
  extra?: ReactNode
  onSelect?: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={disabled} render={trigger}>
        {triggerContent}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className={cx("min-w-44", contentClassName)} data-new-session-menu="" sideOffset={6}>
        <DropdownMenuItem
          className={itemClassName}
          data-new-session="terminal"
          onClick={() => {
            onSelect?.()
            newTerminalStore.set(true)
          }}
        >
          <RiTerminalBoxLine className="text-text-secondary" size={14} />
          New terminal
        </DropdownMenuItem>
        {extra}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
