import type { ComponentType, ReactElement, ReactNode } from "react"

import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { newSessionStore, type SessionKind } from "@/state/new-session"

const KINDS: readonly { kind: SessionKind; label: string; icon: ComponentType<{ className?: string; size?: number }> }[] = [
  { kind: "agent", label: "New agent", icon: SparklesIcon },
  { kind: "terminal", label: "New terminal", icon: TerminalIcon },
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
      <Icon className="text-muted-foreground" size={14} />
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
      <DropdownMenuContent align={align} className={cn("min-w-44", contentClassName)} data-new-session-menu="" sideOffset={6}>
        {KINDS.map((entry) => (
          <NewSessionMenuItem key={entry.kind} className={itemClassName} kind={entry.kind} onSelect={onSelect} />
        ))}
        {extra}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
