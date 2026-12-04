import "./mobile.css"
import type { PlaceSnapshot } from "@/lib/ipc"
import { CompatibilityNoticeCard } from "@/shell/compatibility-notice-card"
import { compatibilityStore, visibleCompatibilityNotices } from "@/state/compatibility"

export function MobileCompatibilityNotice({ places }: { places: readonly PlaceSnapshot[] }) {
  const dismissed = compatibilityStore.use((state) => state.dismissed)
  const notices = visibleCompatibilityNotices(places, dismissed)
  if (notices.length === 0) return null

  return (
    <div
      className="mobile-compatibility mobile-safe-bottom"
      data-mobile-compatibility-notices=""
    >
      {notices.map((notice) => (
        <CompatibilityNoticeCard key={notice.key} notice={notice} surface="mobile" />
      ))}
    </div>
  )
}
