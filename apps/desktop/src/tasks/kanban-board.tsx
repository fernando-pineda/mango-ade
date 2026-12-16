import { RiAddLine } from "@remixicon/react"
import { useRef, useState } from "react"

import type { SessionEntry, SessionKey } from "@/state/places"
import { cx } from "@/utils/cx"

import { COLUMNS, boardKey, columnIndex, liveWorker, moveIndex, ownerOf, type PlacedAgent, type PlacedTask, type TaskFilter } from "./board"
import { TASK_STATUSES, type WorkTaskStatus } from "./ipc"
import { LoadMoreSentinel, usePagedList } from "./paged-list"
import { TaskCard } from "./task-card"

type DropTarget = { status: WorkTaskStatus; before: string | null }

const DRAG_THRESHOLD_PX = 4

export function dropTargetAt(x: number, y: number, dragged: string): DropTarget | null {
  const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-kanban-drop]")
  const status = TASK_STATUSES.find((candidate) => candidate === zone?.dataset.kanbanDrop)
  if (zone == null || status === undefined) return null
  for (const card of zone.querySelectorAll<HTMLElement>("[data-task-key]")) {
    const key = card.dataset.taskKey
    if (key === undefined || key === dragged) continue
    const box = card.getBoundingClientRect()
    if (y < box.top + box.height / 2) return { status, before: key }
  }
  return { status, before: zone.dataset.kanbanNext ?? null }
}

function DropLine() {
  return <div aria-hidden className="h-0.5 shrink-0 rounded-full bg-accent-500" data-drop-indicator="" />
}

function KanbanColumn({
  column,
  cards,
  pageKey,
  pinned,
  target,
  onAddTask,
  renderCard,
}: {
  column: (typeof COLUMNS)[number]
  cards: readonly PlacedTask[]
  pageKey: string
  pinned: string | undefined
  target: DropTarget | null
  onAddTask: (status: WorkTaskStatus) => void
  renderCard: (entry: PlacedTask) => React.ReactNode
}) {
  const { shown, next, count, loadMore } = usePagedList(cards, pageKey, pinned)
  return (
    <section
      aria-label={column.label}
      className={cx(
        "flex min-h-0 min-w-0 flex-col rounded-2xl bg-background-secondary-default transition-[box-shadow] duration-150",
        target !== null && "ring-2 ring-accent-500/40",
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
      <div
        className="no-scrollbar flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2"
        data-kanban-drop={column.status}
        data-kanban-next={next?.key}
        data-paged-scroll=""
      >
        {shown.map((entry) => (
          <div key={entry.key} className="flex flex-col gap-2">
            {target?.before === entry.key ? <DropLine /> : null}
            {renderCard(entry)}
          </div>
        ))}
        {target !== null && target.before === (next?.key ?? null) ? <DropLine /> : null}
        {next === undefined ? null : <LoadMoreSentinel key={count} onVisible={loadMore} />}
        {cards.length === 0 && target === null ? (
          <p className="px-1 py-6 text-center text-caption-1-regular text-text-tertiary">No tasks</p>
        ) : null}
      </div>
    </section>
  )
}

export function KanbanBoard({
  filter,
  tasks,
  columns,
  agents,
  sessions,
  onOpenTask,
  onOpenWorker,
  onAddTask,
  onMoveTask,
}: {
  filter: TaskFilter
  tasks: readonly PlacedTask[]
  columns: Record<WorkTaskStatus, PlacedTask[]>
  agents: readonly PlacedAgent[]
  sessions: ReadonlyMap<SessionKey, SessionEntry>
  onOpenTask: (entry: PlacedTask) => void
  onOpenWorker: (worker: SessionEntry) => void
  onAddTask: (status: WorkTaskStatus) => void
  onMoveTask: (entry: PlacedTask, status: WorkTaskStatus, index: number) => void
}) {
  const [dragged, setDragged] = useState<string | null>(null)
  const [target, setTarget] = useState<DropTarget | null>(null)
  const justDropped = useRef(false)
  const [pin, setPin] = useState<{ key: string; status: WorkTaskStatus; task: string } | null>(null)
  const pageKey = boardKey(filter)
  if (pin !== null && pin.key !== pageKey) setPin(null)

  const move = (entry: PlacedTask, status: WorkTaskStatus, index: number) => {
    if (status === entry.task.status && index === columnIndex(tasks, entry)) return
    onMoveTask(entry, status, index)
  }

  const startDrag = (event: React.PointerEvent<HTMLElement>, entry: PlacedTask) => {
    if (event.button !== 0 || event.pointerType === "touch") return
    const startX = event.clientX
    const startY = event.clientY
    let dragging = false
    const pointerMove = (moved: PointerEvent) => {
      if (!dragging && Math.hypot(moved.clientX - startX, moved.clientY - startY) >= DRAG_THRESHOLD_PX) {
        dragging = true
        setDragged(entry.key)
      }
      if (dragging) setTarget(dropTargetAt(moved.clientX, moved.clientY, entry.key))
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
      const drop = released.type === "pointerup" ? dropTargetAt(released.clientX, released.clientY, entry.key) : null
      if (drop === null) return
      setPin({ key: pageKey, status: drop.status, task: entry.key })
      move(entry, drop.status, moveIndex(tasks, entry, drop.status, drop.before))
    }
    window.addEventListener("pointermove", pointerMove)
    window.addEventListener("pointerup", pointerUp)
    window.addEventListener("pointercancel", pointerUp)
  }

  return (
    <div className={cx("grid min-h-0 flex-1 grid-cols-4 gap-3", dragged !== null && "cursor-grabbing")} data-kanban-board="">
      {COLUMNS.map((column) => (
        <KanbanColumn
          key={column.status}
          cards={columns[column.status]}
          column={column}
          pageKey={pageKey}
          pinned={pin?.status === column.status ? pin.task : undefined}
          target={target?.status === column.status ? target : null}
          renderCard={(entry) => (
            <TaskCard
              dragging={dragged === entry.key}
              entry={entry}
              owner={ownerOf(entry, agents)?.listed ?? null}
              worker={liveWorker(entry.place, entry.task, sessions)}
              onMove={(status) => {
                move(entry, status, moveIndex(tasks, entry, status, null))
              }}
              onOpen={(opened) => {
                if (!justDropped.current) onOpenTask(opened)
              }}
              onOpenWorker={onOpenWorker}
              onPointerDown={(event) => {
                startDrag(event, entry)
              }}
            />
          )}
          onAddTask={onAddTask}
        />
      ))}
    </div>
  )
}
