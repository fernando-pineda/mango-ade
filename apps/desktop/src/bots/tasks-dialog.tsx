import { RiCloseLine, RiDeleteBinLine } from "@remixicon/react"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { useCallback, useEffect, useState } from "react"

import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, useModalClose } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import { Switch } from "@/components/base/switch/switch"
import { Textarea } from "@/components/base/textarea/textarea"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId } from "@/lib/ipc"

import type { Bot } from "./ipc"
import {
  CUSTOM_CRON,
  SCHEDULE_CHOICES,
  botCreateTask,
  botDeleteTask,
  botRunTask,
  botTasks,
  botUpdateTask,
  formatRunTimestamp,
  formatSchedule,
  isPending,
  scheduleChoice,
  scheduleFromChoice,
  taskSpec,
  type ScheduledTask,
  type TaskRunStatus,
} from "./scheduled-tasks"

const PENDING_POLL_MS = 2000
const IDLE_POLL_MS = 15000

function StatusDot({ className }: { className: string }) {
  return <span className={`size-1.5 shrink-0 rounded-full ${className}`} />
}

export function TaskStatus({ status }: { status: TaskRunStatus }) {
  switch (status) {
    case "succeeded":
      return (
        <span className="inline-flex items-center gap-1.5 text-body-2-regular text-text-primary">
          <StatusDot className="bg-lime-500" />
          Completed
        </span>
      )
    case "failed":
      return (
        <span className="inline-flex items-center gap-1.5 text-body-2-regular text-text-destructive">
          <StatusDot className="bg-red-500" />
          Failed
        </span>
      )
    case "skipped":
      return (
        <span className="inline-flex items-center gap-1.5 text-body-2-regular text-status-yellow-text">
          <StatusDot className="bg-yellow-500" />
          Skipped
        </span>
      )
    case "running":
    case "queued":
      return (
        <span className="inline-flex items-center gap-1.5 text-body-2-regular text-text-secondary">
          <SpinnerGlyph className="text-current" size="xs" />
          {status === "running" ? "Running" : "Queued"}
        </span>
      )
    case "idle":
      return (
        <span className="inline-flex items-center gap-1.5 text-body-2-regular text-text-secondary">
          <StatusDot className="bg-foreground-icon-tertiary/40" />
          Idle
        </span>
      )
  }
}

export function TaskForm({
  place,
  botId,
  task,
  onSaved,
  onCancel,
}: {
  place: PlaceId
  botId: number
  task?: ScheduledTask
  onSaved: (task: ScheduledTask) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(task?.name ?? "")
  const [prompt, setPrompt] = useState(task?.prompt ?? "")
  const [choice, setChoice] = useState(task === undefined ? "every:86400" : scheduleChoice(task.schedule))
  const [expression, setExpression] = useState(task?.schedule.kind === "cron" ? task.schedule.expression : "0 9 * * 1-5")
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const spec = { name: name.trim(), prompt: prompt.trim(), schedule: scheduleFromChoice(choice, expression), enabled }
    if (spec.name === "") {
      setError("Enter a task name.")
      return
    }
    if (spec.prompt === "") {
      setError("Enter what the agent should do.")
      return
    }
    if (spec.schedule.kind === "cron" && spec.schedule.expression === "") {
      setError("Enter a cron expression.")
      return
    }
    setSubmitting(true)
    setError(null)
    const saving = task === undefined ? botCreateTask(place, botId, spec) : botUpdateTask(place, botId, task.id, spec)
    saving.then(
      (saved) => {
        setSubmitting(false)
        onSaved(saved)
      },
      (failure: unknown) => {
        setSubmitting(false)
        setError(String(failure))
      },
    )
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-2xl bg-background-secondary-default p-3.5"
      data-slot="task-form"
      onSubmit={handleSubmit}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-body-medium text-text-primary">
          {task === undefined ? "New scheduled task" : `Edit ${task.name}`}
        </span>
        <Button variant="quiet" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Input label="Name" placeholder="Morning digest" size="small" value={name} onChange={setName} />
        <Select
          label="Schedule"
          renderValue={SCHEDULE_CHOICES.find((item) => item.value === choice)?.label ?? formatSchedule(scheduleFromChoice(choice, expression))}
          size="sm"
          value={choice}
          onChange={(next) => {
            if (typeof next === "string") setChoice(next)
          }}
        >
          {SCHEDULE_CHOICES.map((item) => (
            <SelectItem key={item.value} id={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </Select>
      </div>

      {choice === CUSTOM_CRON ? (
        <Input
          fieldClassName="font-mono"
          label="Cron (minute hour day month weekday, local time)"
          placeholder="0 9 * * 1-5"
          size="small"
          value={expression}
          onChange={setExpression}
        />
      ) : null}

      <Textarea
        label="Prompt"
        placeholder="Summarize my unread email and the open pull requests that need me."
        rows={3}
        value={prompt}
        onChange={setPrompt}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Switch isSelected={enabled} size="sm" onChange={setEnabled}>
          Enabled
        </Switch>

        <Button disabled={submitting} type="submit" size="small" leadingIcon={submitting ? PendingGlyph : undefined}>
          {task === undefined ? "Create task" : "Save task"}
        </Button>
      </div>

      {error !== null ? (
        <p className="text-body-2-regular text-text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  )
}

function nextRunLabel(task: ScheduledTask): string {
  if (task.nextRunMs !== null) return `Next ${formatRunTimestamp(task.nextRunMs)}`
  return `Last ${formatRunTimestamp(task.lastRunMs)}`
}

export function TasksDialogBody({
  botName,
  tasks,
  loading,
  loaded,
  loadError,
  actionError,
  editing,
  busyTaskIds,
  onStartCreate,
  onRefresh,
  onEditTask,
  onToggleTask,
  onRunTask,
  onDeleteTask,
  form,
}: {
  botName: string
  tasks: readonly ScheduledTask[]
  loading: boolean
  loaded: boolean
  loadError: string | null
  actionError: string | null
  editing: boolean
  busyTaskIds: ReadonlySet<number>
  onStartCreate: () => void
  onRefresh: () => void
  onEditTask: (task: ScheduledTask) => void
  onToggleTask: (task: ScheduledTask, enabled: boolean) => void
  onRunTask: (task: ScheduledTask) => void
  onDeleteTask: (task: ScheduledTask) => void
  form?: React.ReactNode
}) {
  const close = useModalClose()
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-body-medium text-text-primary">Scheduled tasks</h2>
          <Chip color="neutral" variant="caption">
            {botName}
          </Chip>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!editing ? (
            <Button size="xs" onClick={onStartCreate}>
              New task
            </Button>
          ) : null}
          <Button disabled={loading} variant="quiet" size="xs" leadingIcon={loading ? PendingGlyph : undefined} onClick={onRefresh}>
            Refresh
          </Button>
          <Button aria-label="Close" iconOnly leadingIcon={RiCloseLine} size="xs" variant="quiet" onClick={close} />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-1">
        {loadError !== null || actionError !== null ? (
          <p
            className="rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground"
            role="alert"
          >
            {actionError ?? loadError}
          </p>
        ) : null}

        {editing ? form : null}

        {!loaded && loadError === null ? (
          <div className="flex items-center justify-center gap-2 py-12 text-body-2-regular text-text-secondary">
            <SpinnerGlyph className="text-current" size="xs" />
            Loading scheduled tasks...
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-separator-border">
            <table className="bui-table bui-table-sm table-fixed" data-slot="tasks-table">
              <thead>
                <tr>
                  <th className="w-[46%] sm:w-[40%]">Task</th>
                  <th className="hidden md:table-cell md:w-[18%]">Schedule</th>
                  <th className="w-[22%] sm:w-[14%]">Status</th>
                  <th className="w-[32%] text-end sm:w-[28%]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {tasks.length === 0 ? (
                  <tr>
                    <td className="py-10 text-center whitespace-normal text-text-secondary" colSpan={4}>
                      No scheduled tasks yet. Create one to have the agent run a prompt on a schedule or on demand.
                    </td>
                  </tr>
                ) : (
                  tasks.map((task) => {
                    const busy = busyTaskIds.has(task.id)
                    return (
                      <tr key={task.id} data-task-id={String(task.id)}>
                        <td className="whitespace-normal">
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="truncate text-body-2-medium text-text-primary">{task.name}</span>
                            <p className="line-clamp-2 text-caption-1-regular text-text-secondary" title={task.prompt}>
                              {task.prompt}
                            </p>
                            <span className="truncate text-caption-1-regular text-text-secondary md:hidden">
                              {formatSchedule(task.schedule)} · {nextRunLabel(task)}
                            </span>
                            {task.lastOutput !== null && task.lastOutput.trim() !== "" ? (
                              <p
                                className="line-clamp-2 font-mono text-caption-1-regular text-text-tertiary"
                                data-slot="task-output"
                                title={task.lastOutput}
                              >
                                {task.lastOutput}
                              </p>
                            ) : null}
                          </div>
                        </td>
                        <td className="hidden md:table-cell">
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-body-2-regular text-text-primary" title={formatSchedule(task.schedule)}>
                              {formatSchedule(task.schedule)}
                            </span>
                            <span className="truncate text-caption-1-regular text-text-secondary">{nextRunLabel(task)}</span>
                          </div>
                        </td>
                        <td>
                          <TaskStatus status={task.lastStatus} />
                        </td>
                        <td className="text-end">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1">
                            <Switch
                              aria-label={`Enable ${task.name}`}
                              size="sm"
                              isSelected={task.enabled}
                              isDisabled={busy}
                              onChange={(checked) => {
                                onToggleTask(task, checked)
                              }}
                            />
                            <Button
                              disabled={busy || isPending(task)}
                              variant="secondary"
                              size="xs"
                              onClick={() => {
                                onRunTask(task)
                              }}
                            >
                              Run
                            </Button>
                            <Button
                              aria-label={`Edit ${task.name}`}
                              disabled={busy}
                              variant="quiet"
                              size="xs"
                              onClick={() => {
                                onEditTask(task)
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              aria-label={`Delete ${task.name}`}
                              className="text-text-secondary hover:text-text-destructive"
                              disabled={busy}
                              iconOnly
                              leadingIcon={RiDeleteBinLine}
                              size="xs"
                              variant="quiet"
                              onClick={() => {
                                onDeleteTask(task)
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

type Editing = { kind: "none" } | { kind: "new" } | { kind: "edit"; task: ScheduledTask }

export function TasksDialog({
  place,
  bot,
  open,
  onOpenChange,
}: {
  place: PlaceId
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing>({ kind: "none" })
  const [busyTaskIds, setBusyTaskIds] = useState<ReadonlySet<number>>(() => new Set())

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setTasks(await botTasks(place, bot.id))
      setLoaded(true)
    } catch (failure) {
      setLoadError(String(failure))
    } finally {
      setLoading(false)
    }
  }, [place, bot.id])

  useEffect(() => {
    if (!open) return
    let current = true
    botTasks(place, bot.id).then(
      (nextTasks) => {
        if (!current) return
        setTasks(nextTasks)
        setLoaded(true)
        setLoadError(null)
      },
      (failure: unknown) => {
        if (current) setLoadError(String(failure))
      },
    )
    return () => {
      current = false
    }
  }, [open, place, bot.id])

  const pending = tasks.some(isPending)
  useEffect(() => {
    if (!open) return
    const timer = setInterval(
      () => {
        botTasks(place, bot.id).then(setTasks, () => {})
      },
      pending ? PENDING_POLL_MS : IDLE_POLL_MS,
    )
    return () => {
      clearInterval(timer)
    }
  }, [open, pending, place, bot.id])

  const replaceTask = (updated: ScheduledTask) => {
    setTasks((previous) => previous.map((item) => (item.id === updated.id ? updated : item)))
  }

  const withBusy = <T,>(task: ScheduledTask, verb: string, work: Promise<T>, done: (result: T) => void) => {
    setBusyTaskIds((previous) => new Set(previous).add(task.id))
    setActionError(null)
    const release = () => {
      setBusyTaskIds((previous) => {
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
        setActionError(`Failed to ${verb} task: ${String(failure)}`)
      },
    )
  }

  const closeForm = () => {
    setEditing({ kind: "none" })
  }

  return (
    <Modal aria-label="Scheduled tasks" className="max-h-[88vh]" isOpen={open} size="xl" onOpenChange={onOpenChange}>
      <div className="flex min-h-0 flex-1 flex-col gap-2" data-tasks-dialog="">
        <TasksDialogBody
          actionError={actionError}
          botName={bot.spec.name}
          busyTaskIds={busyTaskIds}
          editing={editing.kind !== "none"}
          form={
            editing.kind === "none" ? null : (
              <TaskForm
                key={editing.kind === "edit" ? editing.task.id : "new"}
                botId={bot.id}
                place={place}
                task={editing.kind === "edit" ? editing.task : undefined}
                onCancel={closeForm}
                onSaved={(saved) => {
                  setTasks((previous) =>
                    previous.some((item) => item.id === saved.id)
                      ? previous.map((item) => (item.id === saved.id ? saved : item))
                      : [...previous, saved],
                  )
                  closeForm()
                }}
              />
            )
          }
          loadError={loadError}
          loaded={loaded}
          loading={loading}
          tasks={tasks}
          onDeleteTask={(task) => {
            withBusy(task, "delete", botDeleteTask(place, bot.id, task.id), () => {
              setTasks((previous) => previous.filter((item) => item.id !== task.id))
            })
          }}
          onEditTask={(task) => {
            setEditing({ kind: "edit", task })
          }}
          onRefresh={() => {
            void refresh()
          }}
          onRunTask={(task) => {
            withBusy(task, "run", botRunTask(place, bot.id, task.id), replaceTask)
          }}
          onStartCreate={() => {
            setEditing({ kind: "new" })
          }}
          onToggleTask={(task, enabled) => {
            withBusy(task, "update", botUpdateTask(place, bot.id, task.id, { ...taskSpec(task), enabled }), replaceTask)
          }}
        />
      </div>
    </Modal>
  )
}
