import type { ReactNode } from "react"

import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { NewSessionMenu } from "@/dialogs/new-session-menu"
import { cn } from "@/lib/utils"

export function SectionHeader({
  title,
  addLabel,
  className,
  extra,
}: {
  title: string
  addLabel: string
  className?: string
  extra?: ReactNode
}) {
  return (
    <header className={cn("flex h-10 shrink-0 items-center justify-between px-3", className)}>
      <span className="font-medium">{title}</span>
      <NewSessionMenu
        extra={extra}
        trigger={
          <button
            aria-label={addLabel}
            data-new-session-trigger=""
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            type="button"
          />
        }
        triggerContent={<PlusIcon animateOnHover size={14} />}
      />
    </header>
  )
}
