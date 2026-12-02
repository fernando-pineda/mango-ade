import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { cn } from "@/lib/utils"

import { formatBotApiError } from "./error-format"

export function BotApiErrorCard({
  error,
  tone = "desktop",
  retrying = false,
  retryDisabled = false,
  statusLabel = null,
  onRetry,
  onDismiss,
}: {
  error: string
  tone?: "desktop" | "mobile"
  retrying?: boolean
  retryDisabled?: boolean
  statusLabel?: string | null
  onRetry?: () => void
  onDismiss?: () => void
}) {
  const formatted = formatBotApiError(error)
  const mobile = tone === "mobile"

  return (
    <div
      className={cn(
        "rounded-2xl border p-3.5 text-left",
        mobile
          ? "border-red-500/25 bg-[#151113] text-white"
          : "border-destructive/30 bg-destructive/10 text-foreground",
      )}
      data-bot-error-card=""
      data-retryable={formatted.retryable ? "true" : "false"}
      role="alert"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg",
            mobile ? "bg-red-500/15 text-red-400" : "bg-destructive/15 text-destructive",
          )}
        >
          <TriangleAlertIcon size={14} />
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          {statusLabel ? (
            <p
              className={cn(
                "text-[11px] font-medium tracking-wide uppercase",
                mobile ? "text-amber-300/90" : "text-muted-foreground",
              )}
              data-bot-error-status=""
            >
              {statusLabel}
            </p>
          ) : null}

          <p className={cn("text-[13px] font-medium leading-snug break-words select-text", mobile ? "text-white" : "text-foreground")}>
            {formatted.summary}
          </p>

          {formatted.detail && formatted.detail !== formatted.summary ? (
            <p
              className={cn(
                "text-[12px] leading-snug break-words select-text",
                mobile ? "text-white/60" : "text-muted-foreground",
              )}
            >
              {formatted.detail}
            </p>
          ) : null}

          {onRetry || onDismiss ? (
            <div className="flex flex-wrap items-center gap-2 pt-1.5">
              {onRetry ? (
                <button
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45",
                    mobile
                      ? "border-white/15 bg-white/[0.1] text-white active:bg-white/[0.2]"
                      : "border-border bg-background text-foreground hover:bg-accent",
                  )}
                  data-bot-error-retry=""
                  disabled={retryDisabled || retrying}
                  type="button"
                  onClick={onRetry}
                >
                  <RefreshCwIcon animate={retrying} loop={retrying} size={13} />
                  <span>{retrying ? "Retrying…" : "Retry"}</span>
                </button>
              ) : null}

              {onDismiss ? (
                <button
                  className={cn(
                    "inline-flex h-8 items-center gap-1 rounded-xl px-2.5 text-[12px] font-medium transition-colors",
                    mobile
                      ? "text-white/65 hover:bg-white/[0.08] hover:text-white active:bg-white/[0.14]"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                  data-bot-error-dismiss=""
                  type="button"
                  onClick={onDismiss}
                >
                  <XIcon size={13} />
                  <span>Dismiss</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
