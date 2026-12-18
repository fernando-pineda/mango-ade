import { RiTimeLine } from "@remixicon/react"

import { EmptyState } from "@/components/empty-state"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { useScheduled } from "./use-scheduled"

export function ScheduledView() {
  const places = placesStore.use((state) => state.places)
  const active = viewStore.use((current) => current === "scheduled")
  const scheduled = useScheduled(places, active)

  if (scheduled.connected.length === 0) {
    return (
      <EmptyState
        description="Connect a machine to see its scheduled tasks."
        icon={RiTimeLine}
        title="No machine connected"
      />
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-scheduled-view="">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-separator-border px-4">
        <h1 className="text-headline-semibold text-text-primary">Scheduled</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
        <ScheduledTasksPanel agents={scheduled.agents} error={scheduled.error} filter={scheduled.filter} tasks={scheduled.tasks} />
      </div>
    </div>
  )
}
