import { RiAddLine, RiArrowDownSLine, RiArrowUpSLine, RiKanbanView2, RiSearchLine } from "@remixicon/react"

import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { EmptyState } from "@/components/empty-state"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession } from "@/state/workspace"
import { cx } from "@/utils/cx"

import { KanbanBoard } from "./kanban-board"
import { ScheduledTasksPanel } from "./scheduled-tasks-panel"
import { moveTask, openTaskEditor, taskFilterStore } from "./store"
import { scheduledOpenStore, useTaskBoard } from "./use-task-board"

const SCHEDULED_SECTION = "tasks-scheduled"

export function openWorker(worker: SessionEntry) {
  openSession(worker.agentKey, worker.key)
}

export function showScheduledSection() {
  scheduledOpenStore.set(true)
  requestAnimationFrame(() => {
    document.getElementById(SCHEDULED_SECTION)?.scrollIntoView({ behavior: "smooth", block: "start" })
  })
}

export function TasksView() {
  const places = placesStore.use((state) => state.places)
  const sessions = placesStore.use((state) => state.sessions)
  const active = viewStore.use((current) => current === "tasks")
  const board = useTaskBoard(places, active)
  const scheduledOpen = scheduledOpenStore.use((current) => current)
  const { place } = board

  if (place === null) {
    return (
      <EmptyState
        description="Connect a machine to see its Tasks board."
        icon={RiKanbanView2}
        title="No machine connected"
      />
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-tasks-view="">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-separator-border px-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="text-headline-semibold text-text-primary">Tasks</h1>
          <span className="truncate text-caption-1-regular text-text-tertiary">{board.snapshot?.label}</span>
        </div>
        <Input
          aria-label="Search tasks"
          className="ms-auto w-56"
          leadingIcon={RiSearchLine}
          placeholder="Search tasks"
          size="small"
          value={board.filter.query}
          onChange={(query) => {
            taskFilterStore.set({ ...taskFilterStore.get(), query })
          }}
        />
        <Button
          aria-controls={SCHEDULED_SECTION}
          aria-expanded={scheduledOpen}
          size="small"
          trailingIcon={scheduledOpen ? RiArrowUpSLine : RiArrowDownSLine}
          variant="secondary"
          onClick={() => {
            scheduledOpenStore.set(!scheduledOpen)
          }}
        >
          Scheduled · {board.scheduled.length}
        </Button>
        <Button
          leadingIcon={RiAddLine}
          size="small"
          onClick={() => {
            openTaskEditor(place, null)
          }}
        >
          New task
        </Button>
      </header>
      {board.actionError === null && board.error === null ? null : (
        <p className="mx-4 mt-3 rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground" role="alert">
          {board.actionError ?? board.error}
        </p>
      )}
      <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <KanbanBoard
          bots={board.bots}
          columns={board.columns}
          filter={board.filter}
          place={place}
          sessions={sessions}
          tasks={board.tasks}
          onAddTask={(status) => {
            openTaskEditor(place, null, status)
          }}
          onMoveTask={(task, status, index) => {
            void moveTask(place, task, status, index)
          }}
          onOpenTask={(task) => {
            openTaskEditor(place, task)
          }}
          onOpenWorker={openWorker}
        />
        <div className={cx(!scheduledOpen && "hidden")} id={SCHEDULED_SECTION}>
          <ScheduledTasksPanel bots={board.bots} error={board.scheduledError} place={place} tasks={board.scheduled} />
        </div>
      </div>
    </div>
  )
}
