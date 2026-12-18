import type { PlaceSnapshot } from "@/lib/ipc"
import { ScheduledTasksPanel } from "@/tasks/scheduled-tasks-panel"
import { useScheduled } from "@/tasks/use-scheduled"

import { MobileHeader } from "./mobile-header"
import { useIsTabletLayout } from "./mobile-layout"

export function MobileScheduledView({ places, onOpenDrawer }: { places: readonly PlaceSnapshot[]; onOpenDrawer: () => void }) {
  const tablet = useIsTabletLayout()
  const scheduled = useScheduled(places, true)

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-mobile-scheduled="">
      <MobileHeader title="Scheduled" onOpenDrawer={onOpenDrawer} />
      <div className="mobile-scroll min-h-0 flex-1 touch-pan-y overflow-y-auto px-3 pt-2 pb-6">
        {scheduled.connected.length === 0 ? (
          <p className="px-1 py-6 text-center text-body-2-regular text-text-secondary">Connect a machine to see its scheduled tasks.</p>
        ) : (
          <ScheduledTasksPanel agents={scheduled.agents} compact={!tablet} error={scheduled.error} filter={scheduled.filter} tasks={scheduled.tasks} />
        )}
      </div>
    </div>
  )
}
