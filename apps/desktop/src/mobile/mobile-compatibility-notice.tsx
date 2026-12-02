import type { PlaceSnapshot } from "@/lib/ipc"
import { CompatibilityNoticeCard } from "@/shell/compatibility-notice-card"
import { compatibilityStore, visibleCompatibilityNotices } from "@/state/compatibility"

export function MobileCompatibilityNotice({ host }: { host: PlaceSnapshot | undefined }) {
  const dismissed = compatibilityStore.use((state) => state.dismissed)
  const notices = host === undefined ? [] : visibleCompatibilityNotices([host], dismissed)
  if (notices.length === 0) return null

  return (
    <div
      className="pointer-events-none fixed inset-x-3 bottom-3 z-30 flex flex-col gap-2 mobile-safe-bottom"
      data-mobile-compatibility-notices=""
    >
      {notices.map((notice) => (
        <CompatibilityNoticeCard key={notice.key} notice={notice} surface="mobile" />
      ))}
    </div>
  )
}
