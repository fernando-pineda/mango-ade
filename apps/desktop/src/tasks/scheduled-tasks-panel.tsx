import { RiAddLine, RiDeleteBinLine, RiPencilLine, RiPlayLine } from "@remixicon/react"
import { useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import type { ListedBot } from "@/bots/ipc"
import {
  botDeleteTask,
  botRunTask,
  botUpdateTask,
  formatRunTimestamp,
  formatSchedule,
  isPending,
  taskSpec,
  type ScheduledTask,
} from "@/bots/scheduled-tasks"
import { TaskForm, TaskStatus } from "@/bots/tasks-dialog"
import { Button } from "@/components/base/buttons/button"
import { Select, SelectItem } from "@/components/base/select/select"
import { Switch } from "@/components/base/switch/switch"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { dropScheduled, replaceScheduled } from "./scheduled"

type Editing = { kind: "none" } | { kind: "new"; bot: number | null } | { kind: "edit"; task: ScheduledTask }

export function scheduleLine(task: ScheduledTask): string {
  const when = task.nextRunMs === null ? `Last ${formatRunTimestamp(task.lastRunMs)}` : `Next ${formatRunTimestamp(task.nextRunMs)}`
  return `${formatSchedule(task.schedule)} · ${when}`
}

export function sortScheduled(tasks: readonly ScheduledTask[], bots: readonly ListedBot[]): ScheduledTask[] {
  const order = new Map(bots.map((listed, index) => [listed.bot.id, index]))
  return [...tasks].sort((a, b) => (order.get(a.botId) ?? 0) - (order.get(b.botId) ?? 0) || a.id - b.id)
}

export function ScheduledTaskRow({
  task,
  owner,
  busy,
  compact = false,
  onToggle,
  onRun,
  onEdit,
  onDelete,
}: {
  task: ScheduledTask
  owner: ListedBot | null
  busy: boolean
  compact?: boolean
  onToggle: (enabled: boolean) => void
  onRun: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <li
      className={cx(
        "flex gap-3 rounded-2xl border border-separator-border bg-background-full p-3",
        compact ? "flex-col" : "items-center",
      )}
      data-scheduled-task={task.id}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {owner === null ? null : <BotAvatar avatar={owner.bot.spec.avatar} size={28} still />}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body-2-medium text-text-primary">{task.name}</span>
          <span className="truncate text-caption-1-regular text-text-secondary">
            {owner?.bot.spec.name ?? "Agent"} · {scheduleLine(task)}
          </span>
        </div>
        <TaskStatus status={task.lastStatus} />
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1">
        <Switch
          aria-label={`Enable ${task.name}`}
          isDisabled={busy}
          isSelected={task.enabled}
          size="sm"
          onChange={onToggle}
        />
        <Button disabled={busy || isPending(task)} leadingIcon={RiPlayLine} size="xs" variant="secondary" onClick={onRun}>
          Run now
        </Button>
        <Button aria-label={`Edit ${task.name}`} disabled={busy} iconOnly leadingIcon={RiPencilLine} size="xs" variant="quiet" onClick={onEdit} />
        <Button
          aria-label={`Delete ${task.name}`}
          className="text-text-secondary hover:text-text-destructive"
          disabled={busy}
          iconOnly
          leadingIcon={RiDeleteBinLine}
          size="xs"
          variant="quiet"
          onClick={onDelete}
        />
      </div>
    </li>
  )
}

export function ScheduledTasksPanel({
  place,
  bots,
  tasks,
  error,
  compact = false,
}: {
  place: PlaceId
  bots: readonly ListedBot[]
  tasks: readonly ScheduledTask[]
  error: string | null
  compact?: boolean
}) {
  const [editing, setEditing] = useState<Editing>({ kind: "none" })
  const [busy, setBusy] = useState<ReadonlySet<number>>(() => new Set())
  const [actionError, setActionError] = useState<string | null>(null)
  const sorted = sortScheduled(tasks, bots)

  const act = <T,>(task: ScheduledTask, verb: string, work: Promise<T>, done: (result: T) => void) => {
    setBusy((previous) => new Set(previous).add(task.id))
    setActionError(null)
    const release = () => {
      setBusy((previous) => {
        const next = new Set(previous)
        next.delete(task.id)
        return next
      })
    }
    work.then(
      (result) => {
        release()
        done(result)
      },
      (failure: unknown) => {
        release()
        setActionError(`Failed to ${verb} ${task.name}: ${String(failure)}`)
      },
    )
  }

  const closeForm = () => {
    setEditing({ kind: "none" })
  }
  const formBot = editing.kind === "edit" ? editing.task.botId : editing.kind === "new" ? editing.bot : null

  return (
    <section aria-label="Scheduled tasks" className="flex min-h-0 flex-col gap-3" data-scheduled-panel="">
      <div className="flex items-center gap-2">
        <h2 className="text-body-medium text-text-primary">Scheduled tasks</h2>
        <span className="text-caption-1-regular text-text-tertiary tabular-nums">{tasks.length}</span>
        {editing.kind === "none" ? (
          <Button
            className="ms-auto"
            disabled={bots.length === 0}
            leadingIcon={RiAddLine}
            size="xs"
            variant="secondary"
            onClick={() => {
              setEditing({ kind: "new", bot: bots[0]?.bot.id ?? null })
            }}
          >
            New scheduled task
          </Button>
        ) : null}
      </div>
      {error !== null || actionError !== null ? (
        <p className="rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground" role="alert">
          {actionError ?? error}
        </p>
      ) : null}
      {editing.kind === "none" ? null : (
        <div className="flex flex-col gap-2" data-scheduled-form="">
          {editing.kind === "new" ? (
            <Select
              label="Agent"
              size="sm"
              value={editing.bot === null ? null : String(editing.bot)}
              onChange={(next) => {
                if (typeof next === "string") setEditing({ kind: "new", bot: Number(next) })
              }}
            >
              {bots.map((listed) => (
                <SelectItem key={listed.bot.id} id={String(listed.bot.id)} textValue={listed.bot.spec.name}>
                  <span className="flex min-w-0 items-center gap-2">
                    <BotAvatar avatar={listed.bot.spec.avatar} size={18} still />
                    <span className="truncate">{listed.bot.spec.name}</span>
                  </span>
                </SelectItem>
              ))}
            </Select>
          ) : null}
          {formBot === null ? null : (
            <TaskForm
              key={editing.kind === "edit" ? editing.task.id : `new-${String(formBot)}`}
              botId={formBot}
              place={place}
              task={editing.kind === "edit" ? editing.task : undefined}
              onCancel={closeForm}
              onSaved={(saved) => {
                replaceScheduled(place, saved)
                closeForm()
              }}
            />
          )}
        </div>
      )}
      {sorted.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-separator-border px-3 py-6 text-center text-body-2-regular text-text-secondary">
          {bots.length === 0 ? "Create an agent to schedule prompts." : "No scheduled tasks yet. Agents run a scheduled prompt on a cron, an interval or on demand."}
        </p>
      ) : (
        <ul className={cx("grid gap-2", compact ? "grid-cols-1" : "grid-cols-1 xl:grid-cols-2")}>
          {sorted.map((task) => (
            <ScheduledTaskRow
              key={task.id}
              busy={busy.has(task.id)}
              compact={compact}
              owner={bots.find((listed) => listed.bot.id === task.botId) ?? null}
              task={task}
              onDelete={() => {
                act(task, "delete", botDeleteTask(place, task.botId, task.id), () => {
                  dropScheduled(place, task.id)
                })
              }}
              onEdit={() => {
                setEditing({ kind: "edit", task })
              }}
              onRun={() => {
                act(task, "run", botRunTask(place, task.botId, task.id), (updated) => {
                  replaceScheduled(place, updated)
                })
              }}
              onToggle={(enabled) => {
                act(task, "update", botUpdateTask(place, task.botId, task.id, { ...taskSpec(task), enabled }), (updated) => {
                  replaceScheduled(place, updated)
                })
              }}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
