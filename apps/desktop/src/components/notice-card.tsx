import type { RemixiconComponentType } from "@remixicon/react"
import type { HTMLAttributes, ReactNode } from "react"

import { CloseButton } from "@/components/base/buttons/close-button"
import { cx } from "@/utils/cx"

export type NoticeTone = "neutral" | "information" | "success" | "warning" | "error"

const TONE: Record<NoticeTone, string> = {
  neutral: "bg-background-tertiary-default text-text-secondary",
  information: "bg-notification-information-background text-notification-information-foreground",
  success: "bg-notification-success-background text-notification-success-foreground",
  warning: "bg-status-yellow-background text-status-yellow-text",
  error: "bg-notification-error-background text-notification-error-foreground",
}

export function NoticeCard({
  icon: Icon,
  media,
  tone = "neutral",
  title,
  description,
  dismissLabel,
  onDismiss,
  dismissDisabled,
  children,
  className,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  icon?: RemixiconComponentType
  media?: ReactNode
  tone?: NoticeTone
  title: ReactNode
  description?: ReactNode
  dismissLabel?: string
  onDismiss?: () => void
  dismissDisabled?: boolean
  children?: ReactNode
}) {
  return (
    <div
      className={cx(
        "relative flex w-full items-start gap-3 overflow-hidden rounded-2xl border border-border-button-default bg-background-primary-default p-4 shadow-dropdown",
        onDismiss && "pe-11",
        className,
      )}
      {...props}
    >
      {media ??
        (Icon ? (
          <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-full", TONE[tone])}>
            <Icon aria-hidden className="size-[18px]" />
          </span>
        ) : null)}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="text-body-medium break-words text-text-primary">{title}</div>
        {description ? <div className="text-body-regular break-words text-text-secondary">{description}</div> : null}
        {children ? <div className="mt-1.5 flex flex-wrap items-center gap-2">{children}</div> : null}
      </div>
      {onDismiss && dismissLabel ? (
        <CloseButton aria-label={dismissLabel} className="absolute end-3 top-3" disabled={dismissDisabled} size="xs" onClick={onDismiss} />
      ) : null}
    </div>
  )
}
