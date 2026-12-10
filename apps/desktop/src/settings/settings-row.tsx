import type { ComponentProps, ReactNode } from "react"

import { cx } from "@/utils/cx"

export function SettingsGroup({ title, children, className, ...props }: ComponentProps<"div"> & { title: string }) {
  return (
    <div className={cx("mb-6 flex flex-col gap-2", className)} {...props}>
      <h3 className="px-3 text-body-2-medium text-text-secondary">{title}</h3>
      <div className="flex w-full flex-col rounded-2xl bg-background-secondary-default ps-3" role="list">
        {children}
      </div>
    </div>
  )
}

export function SettingsRow({
  icon,
  title,
  detail,
  footer,
  children,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  footer?: ReactNode
}) {
  return (
    <div
      className={cx(
        "flex min-h-[52px] w-full flex-wrap items-center gap-x-3 gap-y-2 border-b border-separator-border py-2.5 pe-3 last:border-b-0",
        className,
      )}
      role="listitem"
      {...props}
    >
      <span className="flex size-5 shrink-0 items-center justify-center self-start pt-0.5 text-foreground-icon-secondary">{icon}</span>
      <div className="flex min-w-40 flex-1 flex-col gap-0.5">
        <div className="truncate text-body-regular text-text-primary">{title}</div>
        {detail ? <div className="text-body-2-regular break-words text-text-secondary">{detail}</div> : null}
      </div>
      {children ? <div className="ms-auto flex shrink-0 items-center gap-2">{children}</div> : null}
      {footer ? <div className="flex basis-full items-center justify-between gap-2 ps-8">{footer}</div> : null}
    </div>
  )
}
