import { motion, useReducedMotion } from "motion/react"

import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemTitle } from "@/components/ui/item"
import { cn } from "@/lib/utils"
import {
  dismissCompatibilityNotice,
  openUpdatesSettings,
  type CompatibilityNotice,
} from "@/state/compatibility"

export function CompatibilityNoticeCard({
  notice,
  surface = "desktop",
}: {
  notice: CompatibilityNotice
  surface?: "desktop" | "mobile"
}) {
  const reduceMotion = useReducedMotion() ?? false
  const mobile = surface === "mobile"

  const card = (
    <Item
      className={cn(
        "items-start gap-3 rounded-2xl backdrop-blur-xl backdrop-saturate-150",
        mobile
          ? "border-amber-400/35 bg-zinc-950/95 p-3 text-white shadow-lg"
          : "border-amber-500/35 bg-card/95 p-4 shadow-[0_1px_0_rgba(255,255,255,0.1)_inset,0_1px_2px_rgba(0,0,0,0.04),0_4px_14px_rgba(0,0,0,0.05)] dark:border-amber-400/30 dark:shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_1px_2px_rgba(0,0,0,0.35),0_4px_20px_rgba(0,0,0,0.35)]",
      )}
      variant="outline"
    >
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle
          className={cn(
            "flex w-full items-center gap-1.5 font-semibold leading-snug",
            mobile ? "text-[13px] text-amber-100" : "text-foreground",
          )}
        >
          <TriangleAlertIcon
            aria-hidden
            className={cn("shrink-0", mobile ? "text-amber-400" : "text-amber-500 dark:text-amber-400")}
            size={15}
          />
          <span className="min-w-0 flex-1">{notice.title}</span>
        </ItemTitle>
        <ItemDescription
          className={cn("line-clamp-none leading-relaxed", mobile ? "text-[12px] text-white/75" : undefined)}
        >
          {notice.description}
        </ItemDescription>
      </ItemContent>
      {notice.dismissible ? (
        <ItemActions className="-mt-1 -mr-1 shrink-0">
          <Button
            aria-label={`Dismiss compatibility notice for ${notice.label}`}
            className={cn(
              "rounded-full",
              mobile ? "text-white/60 hover:text-white" : "text-muted-foreground hover:text-foreground",
            )}
            size="icon-xs"
            type="button"
            variant="ghost"
            onClick={() => {
              dismissCompatibilityNotice(notice.key)
            }}
          >
            <XIcon aria-hidden size={14} />
          </Button>
        </ItemActions>
      ) : null}
      <ItemFooter className="justify-start gap-2 pt-1">
        <Button
          size="xs"
          type="button"
          variant="outline"
          onClick={() => {
            openUpdatesSettings()
          }}
        >
          <CloudDownloadIcon aria-hidden data-icon="inline-start" size={12} />
          Open Updates
        </Button>
      </ItemFooter>
    </Item>
  )

  if (mobile) {
    return (
      <div
        className="pointer-events-auto"
        data-mobile-compatibility-notice={notice.place}
        role="status"
      >
        {card}
      </div>
    )
  }

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      aria-live="polite"
      className="pointer-events-auto"
      data-compatibility-notice={notice.place}
      exit={{ opacity: 0, y: 12 }}
      initial={{ opacity: 0, y: 12 }}
      role="status"
      transition={{ duration: reduceMotion ? 0.12 : 0.2, ease: "easeOut" }}
    >
      {card}
    </motion.div>
  )
}
