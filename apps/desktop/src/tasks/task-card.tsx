import { RiArrowRightLine, RiMore2Line, RiTerminalBoxLine } from "@remixicon/react"

import { BotAvatar } from "@/bots/bot-avatar"
import type { ListedBot } from "@/bots/ipc"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/base/dropdown-menu/dropdown-menu"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import type { SessionEntry } from "@/state/places"
import { cx } from "@/utils/cx"

import { COLUMNS, priorityLabel, workerLabel, type PlacedTask } from "./board"
import type { WorkTask, WorkTaskPriority, WorkTaskStatus } from "./ipc"
import { PlaceTag } from "./place-tag"

const PRIORITY_COLORS: Record<WorkTaskPriority, ChipColor> = { low: "gray", medium: "blue", high: "orange" }

export function PriorityChip({ priority }: { priority: WorkTaskPriority }) {
  return (
    <Chip color={PRIORITY_COLORS[priority]} data-priority={priority} variant="caption">
      {priorityLabel(priority)}
    </Chip>
  )
}

export function AgentBadge({ owner }: { owner: ListedBot | null }) {
  if (owner === null) return <span className="truncate text-caption-1-regular text-text-tertiary">No agent</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-task-agent={owner.bot.id}>
      <BotAvatar avatar={owner.bot.spec.avatar} size={16} still />
      <span className="truncate text-caption-1-medium text-text-secondary">{owner.bot.spec.name}</span>
    </span>
  )
}

export function WorkerChip({
  task,
  worker,
  onOpenWorker,
}: {
  task: WorkTask
  worker: SessionEntry | null
  onOpenWorker: (worker: SessionEntry) => void
}) {
  const label = workerLabel(task, worker)
  if (label === null) return null
  const content = (
    <>
      {worker === null ? (
        <RiTerminalBoxLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
      ) : (
        <StateIndicator state={indicatorState(worker, false)} />
      )}
      <span className="truncate">{label}</span>
      {worker === null ? <span className="shrink-0 text-text-tertiary">ended</span> : <RiArrowRightLine aria-hidden className="size-3.5 shrink-0" />}
    </>
  )
  if (worker === null) {
    return (
      <span
        className="flex h-6 min-w-0 items-center gap-1 rounded-lg bg-background-tertiary-default px-1.5 text-caption-1-regular text-text-secondary"
        data-task-worker="ended"
      >
        {content}
      </span>
    )
  }
  return (
    <button
      aria-label={`Open worker ${label}`}
      className="relative z-10 flex h-6 min-w-0 items-center gap-1 rounded-lg bg-background-tertiary-default px-1.5 text-caption-1-medium text-text-primary transition-colors hover:bg-background-tertiary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
      data-task-worker="live"
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onOpenWorker(worker)
      }}
      onPointerDown={(event) => {
        event.stopPropagation()
      }}
    >
      {content}
    </button>
  )
}

export function MoveMenu({ task, onMove }: { task: WorkTask; onMove: (status: WorkTaskStatus) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Move ${task.title}`}
        className="flex size-7 shrink-0 items-center justify-center rounded-lg text-foreground-icon-tertiary transition-colors hover:bg-background-tertiary-default hover:text-foreground-icon-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
        data-task-move=""
        onPointerDown={(event) => {
          event.stopPropagation()
        }}
      >
        <RiMore2Line aria-hidden size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Move to</DropdownMenuLabel>
          {COLUMNS.filter((column) => column.status !== task.status).map((column) => (
            <DropdownMenuItem
              key={column.status}
              onClick={() => {
                onMove(column.status)
              }}
            >
              {column.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function TaskCard({
  entry,
  owner,
  worker,
  dragging = false,
  onOpen,
  onOpenWorker,
  onMove,
  onPointerDown,
}: {
  entry: PlacedTask
  owner: ListedBot | null
  worker: SessionEntry | null
  dragging?: boolean
  onOpen: (entry: PlacedTask) => void
  onOpenWorker: (worker: SessionEntry) => void
  onMove: (status: WorkTaskStatus) => void
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void
}) {
  const { task } = entry
  return (
    <article
      aria-label={task.title}
      className={cx(
        "group relative flex cursor-pointer flex-col gap-2 rounded-2xl border border-separator-border bg-background-full p-3 text-start shadow-xs transition-[opacity,box-shadow,border-color] duration-150 select-none",
        "hover:border-border-button-hover has-[[data-task-open]:focus-visible]:ring-2 has-[[data-task-open]:focus-visible]:ring-border-focus-ring",
        dragging && "opacity-40",
      )}
      data-task-id={task.id}
      data-task-key={entry.key}
      data-task-status={task.status}
      onPointerDown={onPointerDown}
    >
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-body-2-medium break-words text-text-primary">
          <button
            className="text-start outline-none after:absolute after:inset-0 after:rounded-2xl after:content-['']"
            data-task-open=""
            type="button"
            onClick={() => {
              onOpen(entry)
            }}
          >
            {task.title}
          </button>
        </h3>
        <div className="relative z-10">
          <MoveMenu task={task} onMove={onMove} />
        </div>
      </div>
      {task.description.trim() === "" ? null : (
        <p className="line-clamp-2 text-caption-1-regular break-words text-text-secondary" data-task-description="">
          {task.description}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <PriorityChip priority={task.priority} />
        <WorkerChip task={task} worker={worker} onOpenWorker={onOpenWorker} />
      </div>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <AgentBadge owner={owner} />
        <PlaceTag label={entry.placeLabel} />
      </div>
    </article>
  )
}
