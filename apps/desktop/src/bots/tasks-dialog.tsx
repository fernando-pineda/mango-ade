import { useCallback, useEffect, useState } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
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
import { chatRevisionStore } from "./store"

const PENDING_POLL_MS = 2000
const IDLE_POLL_MS = 15000

function StatusDot({ className }: { className: string }) {
  return <span className={`size-1.5 rounded-full ${className}`} />
}

function TaskStatus({ status }: { status: TaskRunStatus }) {
  switch (status) {
    case "succeeded":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
          <StatusDot className="bg-emerald-500" />
          Completed
        </span>
      )
    case "failed":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
          <StatusDot className="bg-destructive" />
          Failed
        </span>
      )
    case "skipped":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-amber-500">
          <StatusDot className="bg-amber-500" />
          Skipped
        </span>
      )
    case "running":
    case "queued":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderIcon animate loop size={11} />
          {status === "running" ? "Running" : "Queued"}
        </span>
      )
    case "idle":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <StatusDot className="bg-muted-foreground/40" />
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
      setError("Enter what the bot should do.")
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
      className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3.5"
      data-slot="task-form"
      onSubmit={handleSubmit}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {task === undefined ? "New scheduled task" : `Edit ${task.name}`}
        </span>
        <Button size="xs" type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Name</span>
          <Input
            className="h-8 text-xs"
            placeholder="Morning digest"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Schedule</span>
          <Select
            value={choice}
            onValueChange={(next) => {
              if (typeof next === "string") setChoice(next)
            }}
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue>{SCHEDULE_CHOICES.find((item) => item.value === choice)?.label ?? formatSchedule(scheduleFromChoice(choice, expression))}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {SCHEDULE_CHOICES.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>

      {choice === CUSTOM_CRON ? (
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Cron (minute hour day month weekday, local time)</span>
          <Input
            className="h-8 font-mono text-xs"
            placeholder="0 9 * * 1-5"
            value={expression}
            onChange={(event) => {
              setExpression(event.target.value)
            }}
          />
        </label>
      ) : null}

      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-muted-foreground">Prompt</span>
        <Textarea
          className="min-h-20 text-xs"
          placeholder="Summarize my unread email and the open pull requests that need me."
          rows={3}
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value)
          }}
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Enabled
        </label>

        <Button disabled={submitting} size="sm" type="submit">
          {submitting ? <LoaderIcon animate loop size={12} /> : null}
          {task === undefined ? "Create task" : "Save task"}
        </Button>
      </div>

      {error !== null ? (
        <p className="text-xs text-destructive" role="alert">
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
  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-3 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <DialogTitle className="truncate text-sm font-semibold text-foreground">Scheduled tasks</DialogTitle>
          <Badge className="font-normal" variant="secondary">
            {botName}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!editing ? (
            <Button size="xs" type="button" onClick={onStartCreate}>
              New task
            </Button>
          ) : null}
          <Button disabled={loading} size="xs" type="button" variant="ghost" onClick={onRefresh}>
            {loading ? <LoaderIcon animate loop size={12} /> : null}
            Refresh
          </Button>
          <DialogClose
            render={
              <Button aria-label="Close" size="icon-sm" type="button" variant="ghost">
                <XIcon size={14} />
              </Button>
            }
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3 sm:px-5">
        {loadError !== null || actionError !== null ? (
          <p
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {actionError ?? loadError}
          </p>
        ) : null}

        {editing ? form : null}

        {!loaded && loadError === null ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <LoaderIcon animate loop size={13} />
            Loading scheduled tasks...
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="table-fixed" data-slot="tasks-table">
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-[46%] sm:w-[40%]">Task</TableHead>
                  <TableHead className="hidden md:table-cell md:w-[18%]">Schedule</TableHead>
                  <TableHead className="w-[22%] sm:w-[14%]">Status</TableHead>
                  <TableHead className="w-[32%] text-right sm:w-[28%]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell className="py-10 text-center text-xs whitespace-normal text-muted-foreground" colSpan={4}>
                      No scheduled tasks yet. Create one to have the bot run a prompt on a schedule or on demand.
                    </TableCell>
                  </TableRow>
                ) : (
                  tasks.map((task) => {
                    const busy = busyTaskIds.has(task.id)
                    return (
                      <TableRow key={task.id} data-task-id={String(task.id)}>
                        <TableCell className="whitespace-normal">
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="truncate text-xs font-medium text-foreground">{task.name}</span>
                            <p className="line-clamp-2 text-[11px] text-muted-foreground" title={task.prompt}>
                              {task.prompt}
                            </p>
                            <span className="truncate text-[11px] text-muted-foreground md:hidden">
                              {formatSchedule(task.schedule)} · {nextRunLabel(task)}
                            </span>
                            {task.lastOutput !== null && task.lastOutput.trim() !== "" ? (
                              <p
                                className="line-clamp-2 font-mono text-[11px] text-muted-foreground/80"
                                data-slot="task-output"
                                title={task.lastOutput}
                              >
                                {task.lastOutput}
                              </p>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-xs text-foreground" title={formatSchedule(task.schedule)}>
                              {formatSchedule(task.schedule)}
                            </span>
                            <span className="truncate text-[11px] text-muted-foreground">{nextRunLabel(task)}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <TaskStatus status={task.lastStatus} />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1">
                            <Switch
                              aria-label={`Enable ${task.name}`}
                              checked={task.enabled}
                              disabled={busy}
                              onCheckedChange={(checked) => {
                                onToggleTask(task, checked)
                              }}
                            />
                            <Button
                              disabled={busy || isPending(task)}
                              size="xs"
                              type="button"
                              variant="outline"
                              onClick={() => {
                                onRunTask(task)
                              }}
                            >
                              Run
                            </Button>
                            <Button
                              aria-label={`Edit ${task.name}`}
                              disabled={busy}
                              size="xs"
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                onEditTask(task)
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              aria-label={`Delete ${task.name}`}
                              className="px-1.5 text-muted-foreground hover:text-destructive"
                              disabled={busy}
                              size="xs"
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                onDeleteTask(task)
                              }}
                            >
                              ×
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] w-[calc(100%-1.5rem)] max-w-3xl flex-col overflow-hidden p-0"
        data-tasks-dialog=""
      >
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
            withBusy(task, "run", botRunTask(place, bot.id, task.id), (updated) => {
              replaceTask(updated)
              chatRevisionStore.set(chatRevisionStore.get() + 1)
            })
          }}
          onStartCreate={() => {
            setEditing({ kind: "new" })
          }}
          onToggleTask={(task, enabled) => {
            withBusy(task, "update", botUpdateTask(place, bot.id, task.id, { ...taskSpec(task), enabled }), replaceTask)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
