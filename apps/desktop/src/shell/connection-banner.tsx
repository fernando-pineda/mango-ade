import { Toast } from "rift-ds"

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
      <BotNotificationToasts className="fixed top-16 right-4 z-30 w-96" />
      <div className="pointer-events-none fixed right-4 bottom-4 z-30 flex w-96 flex-col gap-2">
        {compatibilityNotices.map((notice) => (
          <CompatibilityNoticeCard key={notice.key} notice={notice} />
        ))}
        {shown.map((item) => (
          <Toast
            key={item.place}
            className="pointer-events-auto"
            data-banner={item.place}
            description={item.description}
            icon={item.kind === "lost" || item.kind === "unreachable" ? "sync_problem" : "error"}
            title={item.title}
            variant={item.kind === "lost" || item.kind === "unreachable" ? "warning" : "error"}
          />
        ))}
        <UpdateToast />
      </div>
    </>
  )
}
