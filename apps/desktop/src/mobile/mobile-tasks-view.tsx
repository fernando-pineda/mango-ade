import { RiAddLine } from "@remixicon/react"
import type { PlaceSnapshot } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { placesStore, type SessionEntry } from "@/state/places"
import { COLUMNS, boardKey, liveWorker, moveIndex, ownerOf } from "@/tasks/board"
import { KanbanBoard } from "@/tasks/kanban-board"
import type { WorkTaskStatus } from "@/tasks/ipc"
import { LoadMoreSentinel, usePagedList } from "@/tasks/paged-list"
import { ScheduledTasksPanel } from "@/tasks/scheduled-tasks-panel"
import { moveTask, openTaskEditor } from "@/tasks/store"
import { TaskCard } from "@/tasks/task-card"
import { useTaskBoard } from "@/tasks/use-task-board"
import { cx } from "@/utils/cx"

import { MobileHeader } from "./mobile-header"
import { useIsTabletLayout } from "./mobile-layout"

export type MobileTasksTab = WorkTaskStatus | "scheduled"

export const mobileTasksTabStore = createStore<MobileTasksTab>("backlog")

export function MobileTasksView({
  places,
  onOpenDrawer,
  onSelectSession,
}: {
  places: readonly PlaceSnapshot[]
  onOpenDrawer: () => void
  onSelectSession: (entry: SessionEntry) => void
}) {
  const tablet = useIsTabletLayout()
  const tab = mobileTasksTabStore.use((current) => current)
  const sessions = placesStore.use((state) => state.sessions)
  const board = useTaskBoard(places, true)
  const { newPlace } = board
  const pills: { id: MobileTasksTab; label: string; count: number }[] = [
    ...COLUMNS.map((column) => ({ id: column.status, label: column.label, count: board.columns[column.status].length })),
    { id: "scheduled", label: "Scheduled", count: board.scheduled.length },
  ]
  const cards = tab === "scheduled" ? [] : board.columns[tab]
  const { shown, next, count, loadMore } = usePagedList(cards, `${tab}:${boardKey(board.filter)}`)

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-mobile-tasks="">
      <MobileHeader
        title="Tasks"
        trailing={
          newPlace === null || (!tablet && tab === "scheduled") ? null : (
            <button
              aria-label="New task"
              className="flex size-9 items-center justify-center rounded-xl text-text-primary transition-colors active:bg-background-tertiary-default"
              data-mobile-new-task=""
              type="button"
              onClick={() => {
                openTaskEditor(newPlace, null, tablet || tab === "scheduled" ? "backlog" : tab)
              }}
            >
              <RiAddLine size={20} />
            </button>
          )
        }
        onOpenDrawer={onOpenDrawer}
      />
      {tablet && newPlace !== null ? (
        <div className="mobile-scroll no-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4" data-mobile-task-board="">
          {board.actionError === null && board.error === null ? null : (
            <p className="rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground" role="alert">
              {board.actionError ?? board.error}
            </p>
          )}
          <div className="mobile-scroll no-scrollbar -mx-4 flex overflow-x-auto px-4">
            <div className="flex min-w-[54rem] flex-1">
              <KanbanBoard
                agents={board.agents}
                columns={board.columns}
                filter={board.filter}
                sessions={sessions}
                tasks={board.tasks}
                onAddTask={(status) => {
                  openTaskEditor(newPlace, null, status)
                }}
                onMoveTask={(entry, status, index) => {
                  void moveTask(entry.place, entry.task.id, status, index)
                }}
                onOpenTask={(entry) => {
                  openTaskEditor(entry.place, entry.task)
                }}
                onOpenWorker={onSelectSession}
              />
            </div>
          </div>
          <ScheduledTasksPanel agents={board.agents} error={board.scheduledError} tasks={board.scheduled} />
        </div>
      ) : (
        <>
          <div aria-label="Task columns" className="mobile-scroll flex shrink-0 gap-1.5 overflow-x-auto px-3 py-2.5" role="group">
            {pills.map((pill) => {
              const selected = pill.id === tab
              return (
                <button
                  key={pill.id}
                  aria-pressed={selected}
                  className={cx(
                    "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-body-2-medium transition-colors",
                    selected
                      ? "border-border-button-active bg-background-tertiary-default text-text-primary"
                      : "border-separator-border text-text-secondary active:bg-background-tertiary-default",
                  )}
                  data-mobile-task-tab={pill.id}
                  type="button"
                  onClick={() => {
                    mobileTasksTabStore.set(pill.id)
                  }}
                >
                  {pill.label}
                  <span className="text-caption-1-regular text-text-tertiary tabular-nums">{pill.count}</span>
                </button>
              )
            })}
          </div>
          <div className="mobile-scroll no-scrollbar min-h-0 flex-1 touch-pan-y overflow-y-auto px-3 pb-6" data-paged-scroll="">
            {newPlace === null ? (
              <p className="px-1 py-6 text-center text-body-2-regular text-text-secondary">Connect a machine to see its Tasks board.</p>
            ) : tab === "scheduled" ? (
              <ScheduledTasksPanel compact agents={board.agents} error={board.scheduledError} tasks={board.scheduled} />
            ) : (
              <div className="flex flex-col gap-2">
                {board.actionError === null && board.error === null ? null : (
                  <p className="rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground" role="alert">
                    {board.actionError ?? board.error}
                  </p>
                )}
                {cards.length === 0 ? (
                  <p className="px-1 py-10 text-center text-body-2-regular text-text-tertiary">No tasks in this column.</p>
                ) : (
                  shown.map((entry) => (
                    <TaskCard
                      key={entry.key}
                      entry={entry}
                      owner={ownerOf(entry, board.agents)?.listed ?? null}
                      worker={liveWorker(entry.place, entry.task, sessions)}
                      onMove={(status) => {
                        void moveTask(entry.place, entry.task.id, status, moveIndex(board.tasks, entry, status, null))
                      }}
                      onOpen={(opened) => {
                        openTaskEditor(opened.place, opened.task)
                      }}
                      onOpenWorker={onSelectSession}
                    />
                  ))
                )}
                {next === undefined ? null : <LoadMoreSentinel key={count} onVisible={loadMore} />}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
