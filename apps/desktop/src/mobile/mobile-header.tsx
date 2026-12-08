import type { ReactNode } from "react"

import { LayersIcon } from "@/components/animate-ui/icons/layers"
import type { PlaceId } from "@/lib/ipc"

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
  return (
    <header
      className="mobile-safe-top shrink-0 border-b border-white/[0.08] bg-black"
      data-slot="mobile-header"
    >
      <div className="flex h-13 items-center gap-2.5 px-3">
        <button
          aria-label="Open navigation drawer"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl text-white/80 transition-colors active:bg-white/[0.1] active:text-white"
          data-mobile-drawer-toggle
          type="button"
          onClick={onOpenDrawer}
        >
          <LayersIcon size={19} />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2">
          {leadingExtra}
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-semibold tracking-tight text-white">{title}</p>
            {subtitle ? <p className="truncate text-[11px] text-white/50">{subtitle}</p> : null}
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
      className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-200"
      data-mobile-offline-banner=""
      role="status"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-amber-400" />
      <span className="min-w-0 flex-1 truncate">{message}</span>
      {reconnect.length > 0 ? (
        <button
          className="-my-1 shrink-0 rounded-lg border border-amber-400/30 px-2.5 py-1 text-[12px] font-medium text-amber-100 transition-colors active:bg-amber-400/15"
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
