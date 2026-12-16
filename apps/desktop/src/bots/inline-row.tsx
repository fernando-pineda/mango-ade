import { RiArrowDownSLine } from "@remixicon/react"
import type { ReactNode } from "react"

import { ShimmerText } from "@/components/application/agent-log/agent-log"
import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"

import type { ToolState } from "./tool-parts"

export function openSource(href: string) {
  openUrl(href).catch(report)
}

type InlineRowProps = {
  verb: string
  detail: string
  href: string | null
  state: ToolState
  open: boolean
  onOpenChange: ((open: boolean) => void) | null
  attrs: Readonly<Record<string, string>>
  children: ReactNode
}

export function InlineRow({ verb, detail, href, state, open, onOpenChange, attrs, children }: InlineRowProps) {
  const failed = state === "failed"
  const label = <span className={cx("block truncate", failed ? "text-text-destructive" : "text-text-secondary")}>{state === "running" ? <ShimmerText>{verb}</ShimmerText> : verb}</span>
  return (
    <div className="flex min-w-0 flex-col gap-1.5" {...attrs}>
      <div className="relative flex min-h-6 min-w-0 items-center gap-2 text-body-medium">
        {onOpenChange === null ? (
          <span className="max-w-3/5 shrink-0">{label}</span>
        ) : (
          <button
            aria-expanded={open}
            aria-label={`${verb} ${detail}`.trim()}
            className="max-w-3/5 shrink-0 cursor-pointer outline-none before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-border-focus-ring"
            type="button"
            onClick={() => {
              onOpenChange(!open)
            }}
          >
            {label}
          </button>
        )}
        {open || detail === "" ? null : (
          <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-text-primary [mask-image:linear-gradient(to_right,#000_calc(100%-1.5rem),transparent)]" data-inline-detail="">
            {href === null ? (
              detail
            ) : (
              <a
                className="relative z-10 underline"
                href={href}
                onClick={(event) => {
                  event.preventDefault()
                  openSource(href)
                }}
              >
                {detail}
              </a>
            )}
          </span>
        )}
        {open ? (
          <>
            {failed ? <span className="text-caption-2-medium text-text-destructive">Failed</span> : null}
            <RiArrowDownSLine aria-hidden className="ms-auto size-4 shrink-0 text-foreground-icon-tertiary" />
          </>
        ) : null}
      </div>
      {open ? children : null}
    </div>
  )
}
