import { RiErrorWarningLine, RiWifiOffLine } from "@remixicon/react"
import { AnimatePresence, motion } from "motion/react"

import { NoticeCard } from "@/components/notice-card"
import { isLocalPlace, type PlaceSnapshot } from "@/lib/ipc"
import { BotNotificationToasts } from "@/notifications/bot-toast"
import { CompatibilityNoticeCard } from "@/shell/compatibility-notice-card"
import { UpdateToast } from "@/shell/update-toast"
import { compatibilityStore, visibleCompatibilityNotices } from "@/state/compatibility"
import { placesStore } from "@/state/places"

function message(snapshot: PlaceSnapshot): { title: string; description: string } | null {
  const { label, status } = snapshot
  switch (status.kind) {
    case "lost":
      return { title: `${label} connection lost, reconnecting`, description: status.reason }
    case "unreachable":
      return !isLocalPlace(snapshot.place)
        ? { title: `Can't reach ${label}, retrying`, description: status.reason }
        : null
    case "unsupported":
      return { title: `${label} has no session service`, description: "Update the daemon." }
    case "invalid":
      return { title: `${label} is not configured correctly`, description: status.reason }
    case "mismatch":
    case "connecting":
    case "updating":
    case "connected":
      return null
  }
}

export function ConnectionBanner() {
  const places = placesStore.use((state) => state.places)
  const dismissed = compatibilityStore.use((state) => state.dismissed)

  const shown = places.flatMap((snapshot) => {
    const text = message(snapshot)
    return text ? [{ place: snapshot.place, kind: snapshot.status.kind, ...text }] : []
  })
  const compatibilityNotices = visibleCompatibilityNotices(places, dismissed)

  return (
    <>
      <BotNotificationToasts className="fixed end-6 top-6 z-30 w-96" />
      <div className="pointer-events-none fixed end-6 bottom-6 z-30 flex w-96 flex-col gap-2">
        <AnimatePresence initial={false}>
          {compatibilityNotices.map((notice) => (
            <CompatibilityNoticeCard key={notice.key} notice={notice} />
          ))}
          {shown.map((item) => (
            <motion.div
              key={item.place}
              animate={{ opacity: 1, y: 0 }}
              className="pointer-events-auto"
              data-banner={item.place}
              exit={{ opacity: 0, y: 12 }}
              initial={{ opacity: 0, y: 12 }}
              role={item.kind === "lost" ? "status" : "alert"}
            >
              <NoticeCard
                description={item.description}
                icon={item.kind === "lost" || item.kind === "unreachable" ? RiWifiOffLine : RiErrorWarningLine}
                title={item.title}
                tone={item.kind === "lost" || item.kind === "unreachable" ? "warning" : "error"}
              />
            </motion.div>
          ))}
        </AnimatePresence>
        <UpdateToast />
      </div>
    </>
  )
}
