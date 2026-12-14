import { RiMenuLine } from "@remixicon/react"

import { JourneyReview } from "./journey-review"
import { useDesignPlace } from "./session"

export default function MobileDesignView({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  useDesignPlace(true)
  return (
    <div className="mobile-safe-top relative flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-design-mobile="">
      <JourneyReview
        leading={
          <button aria-label="Open navigation drawer" className="ujr-control is-icon" type="button" onClick={onOpenDrawer}>
            <RiMenuLine aria-hidden size={18} />
          </button>
        }
        mobile
      />
    </div>
  )
}
