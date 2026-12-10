import type { RemixiconComponentType } from "@remixicon/react"
import type { HTMLAttributes, ReactNode } from "react"

import { cx } from "@/utils/cx"

export function EmptyState({
  icon: Icon,
  title,
  description,
  children,
  className,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  icon: RemixiconComponentType
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className={cx("flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center", className)} {...props}>
      <div className="flex max-w-sm flex-col items-center gap-2">
        <span className="mb-1 flex size-12 items-center justify-center rounded-2xl bg-background-tertiary-default text-foreground-icon-secondary">
          <Icon aria-hidden className="size-6" />
        </span>
        <h2 className="text-title-3-semibold text-text-primary">{title}</h2>
        {description ? <p className="text-body-regular text-balance text-text-secondary">{description}</p> : null}
      </div>
      {children}
    </div>
  )
}
