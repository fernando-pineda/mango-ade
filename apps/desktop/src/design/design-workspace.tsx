import { JourneyReview } from "./journey-review"
import { useDesignPlace } from "./session"

export default function DesignWorkspace() {
  useDesignPlace(false)
  return (
    <div className="flex h-full min-h-0 flex-col" data-design-workspace="">
      <JourneyReview mobile={false} />
    </div>
  )
}
