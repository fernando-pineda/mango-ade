import { RiAlertLine, RiDownloadCloud2Line } from "@remixicon/react"
import { motion, useReducedMotion } from "motion/react"

import { Button } from "@/components/base/buttons/button"
import { NoticeCard } from "@/components/notice-card"
import { dismissCompatibilityNotice, openUpdatesSettings, type CompatibilityNotice } from "@/state/compatibility"

export function CompatibilityNoticeCard({
  notice,
  surface = "desktop",
}: {
  notice: CompatibilityNotice
  surface?: "desktop" | "mobile"
}) {
  const reduceMotion = useReducedMotion() ?? false

  const card = (
    <NoticeCard
      description={notice.description}
      dismissLabel={notice.dismissible ? `Dismiss compatibility notice for ${notice.label}` : undefined}
      icon={RiAlertLine}
      title={notice.title}
      tone="warning"
      onDismiss={
        notice.dismissible
          ? () => {
              dismissCompatibilityNotice(notice.key)
            }
          : undefined
      }
    >
      <Button
        leadingIcon={RiDownloadCloud2Line}
        size="small"
        variant="secondary"
        onClick={() => {
          openUpdatesSettings()
        }}
      >
        Open Updates
      </Button>
    </NoticeCard>
  )

  if (surface === "mobile") {
    return (
      <div className="pointer-events-auto" data-mobile-compatibility-notice={notice.place} role="status">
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
