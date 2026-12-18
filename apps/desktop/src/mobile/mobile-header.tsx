import { RiStackLine } from "@remixicon/react"
import type { ReactNode } from "react"

import type { PlaceId } from "@/lib/ipc"

import { useIsTabletLayout } from "./mobile-layout"
import { reconnectPlaces } from "./mobile-reconnect"

export function MobileHeader({
  title,
  subtitle,
  leadingExtra,
  trailing,
  onOpenDrawer,
}: {
  title: string
  subtitle?: string | null
  leadingExtra?: ReactNode
  trailing?: ReactNode
  onOpenDrawer: () => void
}) {
  const tablet = useIsTabletLayout()
  return (
    <header
      className="mobile-safe-top shrink-0 border-b border-separator-border bg-background-full"
      data-slot="mobile-header"
    >
      <div className="flex h-13 items-center gap-2.5 px-3">
        <button
          aria-label={tablet ? "Toggle sidebar" : "Open navigation drawer"}
          className="flex size-9 shrink-0 items-center justify-center rounded-xl text-text-primary transition-colors active:bg-background-tertiary-default active:text-text-primary"
          data-mobile-drawer-toggle
          type="button"
          onClick={onOpenDrawer}
        >
          <RiStackLine size={19} />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2">
          {leadingExtra}
          <div className="min-w-0 flex-1">
            <p className="truncate text-headline-semibold text-text-primary">{title}</p>
            {subtitle ? <p className="truncate text-caption-2-regular text-text-secondary">{subtitle}</p> : null}
          </div>
        </div>

        {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
      </div>
    </header>
  )
}

export function MobileOfflineBanner({
  message,
  reconnect = [],
}: {
  message: string | null
  reconnect?: readonly PlaceId[]
}) {
  if (message === null) return null
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-separator-border bg-status-yellow-background px-3 py-1.5 text-caption-1-regular text-status-yellow-text"
      data-mobile-offline-banner=""
      role="status"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-yellow-500" />
      <span className="min-w-0 flex-1 truncate">{message}</span>
      {reconnect.length > 0 ? (
        <button
          className="-my-1 shrink-0 rounded-lg border border-current/30 px-2.5 py-1 text-caption-1-medium transition-colors active:bg-background-tertiary-default"
          data-mobile-reconnect=""
          type="button"
          onClick={() => {
            reconnectPlaces(reconnect)
          }}
        >
          Reconnect
        </button>
      ) : null}
    </div>
  )
}
