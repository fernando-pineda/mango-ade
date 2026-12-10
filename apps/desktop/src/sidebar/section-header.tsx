import { RiAddLine } from "@remixicon/react"
import type { ReactNode } from "react"

import { NewSessionMenu } from "@/dialogs/new-session-menu"
import { cx } from "@/utils/cx"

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
    <header className={cx("flex h-10 shrink-0 items-center justify-between ps-4 pe-3", className)}>
      <span className="text-body-2-medium text-text-secondary">{title}</span>
      <NewSessionMenu
        extra={extra}
        trigger={
          <button
            aria-label={addLabel}
            data-new-session-trigger=""
            className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-secondary outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            type="button"
          />
        }
        triggerContent={<RiAddLine size={18} />}
      />
    </header>
  )
}
