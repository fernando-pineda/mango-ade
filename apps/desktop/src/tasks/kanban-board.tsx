import { RiAddLine } from "@remixicon/react"
import { useRef, useState } from "react"

import type { ListedBot } from "@/bots/ipc"
import type { PlaceId } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import { cx } from "@/utils/cx"

import { COLUMNS, columnTasks, liveWorker, moveIndex, ownerOf } from "./board"
import { TASK_STATUSES, type WorkTask, type WorkTaskStatus } from "./ipc"
import { TaskCard } from "./task-card"

type DropTarget = { status: WorkTaskStatus; before: number | null }

const DRAG_THRESHOLD_PX = 4

export function dropTargetAt(x: number, y: number, dragged: number): DropTarget | null {
  const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-kanban-drop]")
  const status = TASK_STATUSES.find((candidate) => candidate === zone?.dataset.kanbanDrop)
  if (zone == null || status === undefined) return null
  for (const card of zone.querySelectorAll<HTMLElement>("[data-task-id]")) {
    const id = Number(card.dataset.taskId)
    if (id === dragged) continue
    const box = card.getBoundingClientRect()
    if (y < box.top + box.height / 2) return { status, before: id }
  }
  return { status, before: null }
}

function DropLine() {
  return <div aria-hidden className="h-0.5 shrink-0 rounded-full bg-accent-500" data-drop-indicator="" />
}

export function KanbanBoard({
  place,
  tasks,
  columns,
  bots,
  sessions,
  onOpenTask,
  onOpenWorker,
  onAddTask,
  onMoveTask,
}: {
  place: PlaceId
  tasks: readonly WorkTask[]
  columns: Record<WorkTaskStatus, WorkTask[]>
  bots: readonly ListedBot[]
  sessions: ReadonlyMap<SessionKey, SessionEntry>
  onOpenTask: (task: WorkTask) => void
  onOpenWorker: (worker: SessionEntry) => void
  onAddTask: (status: WorkTaskStatus) => void
  onMoveTask: (task: number, status: WorkTaskStatus, index: number) => void
}) {
  const [dragged, setDragged] = useState<number | null>(null)
  const [target, setTarget] = useState<DropTarget | null>(null)
  const justDropped = useRef(false)

  const move = (task: WorkTask, status: WorkTaskStatus, index: number) => {
    const current = columnTasks(tasks, task.status).findIndex((candidate) => candidate.id === task.id)
    if (status === task.status && index === current) return
    onMoveTask(task.id, status, index)
  }

  const startDrag = (event: React.PointerEvent<HTMLElement>, task: WorkTask) => {
    if (event.button !== 0) return
    const startX = event.clientX
    const startY = event.clientY
    let dragging = false
    const pointerMove = (moved: PointerEvent) => {
      if (!dragging && Math.hypot(moved.clientX - startX, moved.clientY - startY) >= DRAG_THRESHOLD_PX) {
        dragging = true
        setDragged(task.id)
      }
      if (dragging) setTarget(dropTargetAt(moved.clientX, moved.clientY, task.id))
    }
    const pointerUp = (released: PointerEvent) => {
      window.removeEventListener("pointermove", pointerMove)
      window.removeEventListener("pointerup", pointerUp)
      window.removeEventListener("pointercancel", pointerUp)
      setDragged(null)
      setTarget(null)
      if (!dragging) return
      justDropped.current = true
      setTimeout(() => {
        justDropped.current = false
      }, 0)
      const drop = released.type === "pointerup" ? dropTargetAt(released.clientX, released.clientY, task.id) : null
      if (drop !== null) move(task, drop.status, moveIndex(tasks, task.id, drop.status, drop.before))
    }
    window.addEventListener("pointermove", pointerMove)
    window.addEventListener("pointerup", pointerUp)
    window.addEventListener("pointercancel", pointerUp)
  }

  return (
    <div className={cx("grid min-h-0 flex-1 grid-cols-4 gap-3", dragged !== null && "cursor-grabbing")} data-kanban-board="">
      {COLUMNS.map((column) => {
        const cards = columns[column.status]
        const over = target?.status === column.status
        return (
          <section
            key={column.status}
            aria-label={column.label}
            className={cx(
              "flex min-h-0 min-w-0 flex-col rounded-2xl bg-background-secondary-default transition-[box-shadow] duration-150",
              over && "ring-2 ring-accent-500/40",
            )}
            data-kanban-column={column.status}
          >
            <header className="flex h-10 shrink-0 items-center gap-2 px-3">
              <h2 className="text-body-2-medium text-text-primary">{column.label}</h2>
              <span className="text-caption-1-regular text-text-tertiary tabular-nums" data-column-count="">
                {cards.length}
              </span>
              <button
                aria-label={`New task in ${column.label}`}
                className="ms-auto flex size-7 items-center justify-center rounded-lg text-foreground-icon-tertiary transition-colors hover:bg-background-tertiary-default hover:text-foreground-icon-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
                type="button"
                onClick={() => {
                  onAddTask(column.status)
                }}
              >
                <RiAddLine aria-hidden size={16} />
              </button>
            </header>
            <div className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2" data-kanban-drop={column.status}>
              {cards.map((task) => (
                <div key={task.id} className="flex flex-col gap-2">
                  {over && target.before === task.id ? <DropLine /> : null}
                  <TaskCard
                    dragging={dragged === task.id}
                    owner={ownerOf(task, bots)}
                    task={task}
                    worker={liveWorker(place, task, sessions)}
                    onMove={(status) => {
                      move(task, status, moveIndex(tasks, task.id, status, null))
                    }}
                    onOpen={(opened) => {
                      if (!justDropped.current) onOpenTask(opened)
                    }}
                    onOpenWorker={onOpenWorker}
                    onPointerDown={(event) => {
                      startDrag(event, task)
                    }}
                  />
                </div>
              ))}
              {over && target.before === null ? <DropLine /> : null}
              {cards.length === 0 && !over ? (
                <p className="px-1 py-6 text-center text-caption-1-regular text-text-tertiary">No tasks</p>
              ) : null}
            </div>
          </section>
        )
      })}
    </div>
  )
}
