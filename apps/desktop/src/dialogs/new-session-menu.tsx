import { RiSparkling2Line, RiTerminalBoxLine, type RemixiconComponentType } from "@remixicon/react"
import type { ReactElement, ReactNode } from "react"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { cx } from "@/utils/cx"
import { newSessionStore, type SessionKind } from "@/state/new-session"

const KINDS: readonly { kind: SessionKind; label: string; icon: RemixiconComponentType }[] = [
  { kind: "agent", label: "New agent", icon: RiSparkling2Line },
  { kind: "terminal", label: "New terminal", icon: RiTerminalBoxLine },
]

export function NewSessionMenuItem({
  kind,
  disabled = false,
  className,
  onSelect,
}: {
  kind: SessionKind
  disabled?: boolean
  className?: string
  onSelect?: () => void
}) {
  const entry = KINDS.find((candidate) => candidate.kind === kind)
  if (entry === undefined) return null
  const Icon = entry.icon
  return (
    <DropdownMenuItem
      className={className}
      data-new-session={kind}
      disabled={disabled}
      onClick={() => {
        onSelect?.()
        newSessionStore.set(kind)
      }}
    >
      <Icon className="text-text-secondary" size={14} />
      {entry.label}
    </DropdownMenuItem>
  )
}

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
        {KINDS.map((entry) => (
          <NewSessionMenuItem key={entry.kind} className={itemClassName} kind={entry.kind} onSelect={onSelect} />
        ))}
        {extra}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
