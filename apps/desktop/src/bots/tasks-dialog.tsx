import { useCallback, useEffect, useMemo, useState } from "react"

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

import {
  SCHEDULE_PRESETS,
  botComposioActions,
  botComposioStatus,
  botCreateTask,
  botDeleteTask,
  botRunTask,
  botTasks,
  botUpdateTask,
  formatRunTimestamp,
  formatSchedule,
  sortIntegrations,
  validateParamsJson,
  type AutomatedTask,
  type ComposioActionInfo,
  type ComposioIntegration,
  type ComposioOverview,
  type TaskRunStatus,
} from "./composio-tasks"
import type { Bot } from "./ipc"
import { ProviderIcon } from "./provider-icon"
import { chatRevisionStore } from "./store"

function TaskStatus({ status }: { status: TaskRunStatus }) {
  switch (status) {
    case "succeeded":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Completed
        </span>
      )
    case "failed":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
          <span className="size-1.5 rounded-full bg-destructive" />
          Failed
        </span>
      )
    case "running":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderIcon animate loop size={11} />
          Running
        </span>
      )
    case "idle":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          Idle
        </span>
      )
  }
}

function CreateTaskForm({
  place,
  botId,
  integrations,
  onCreated,
  onCancel,
}: {
  place: PlaceId
  botId: number
  integrations: readonly ComposioIntegration[]
  onCreated: (task: AutomatedTask) => void
  onCancel: () => void
}) {
  const defaultToolkit =
    integrations.find((item) => item.state === "connected")?.toolkit ?? integrations[0]?.toolkit ?? ""
  const [name, setName] = useState("")
  const [toolkit, setToolkit] = useState(defaultToolkit)
  const [action, setAction] = useState("")
  const [paramsJson, setParamsJson] = useState("{}")
  const [scheduleSecs, setScheduleSecs] = useState("900")
  const [enabled, setEnabled] = useState(true)
  const [loadedActions, setLoadedActions] = useState<{ toolkit: string; items: ComposioActionInfo[] } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trimmedToolkit = toolkit.trim()
  const actions = loadedActions?.toolkit === trimmedToolkit ? loadedActions.items : []
  const loadingActions = trimmedToolkit !== "" && loadedActions?.toolkit !== trimmedToolkit

  useEffect(() => {
    if (trimmedToolkit === "") return
    let current = true
    botComposioActions(place, botId, trimmedToolkit).then(
      (loaded) => {
        if (!current) return
        setLoadedActions({ toolkit: trimmedToolkit, items: loaded })
        setAction((previous) => (previous.trim() === "" ? (loaded[0]?.slug ?? "") : previous))
      },
      () => {
        if (!current) return
        setLoadedActions({ toolkit: trimmedToolkit, items: [] })
      },
    )
    return () => {
      current = false
    }
  }, [place, botId, trimmedToolkit])

  const selectableIntegrations = useMemo(() => {
    const selected = integrations.find((item) => item.toolkit === toolkit)
    const connected = integrations.filter((item) => item.state === "connected")
    const base = connected.length > 0 ? connected : integrations.slice(0, 50)
    if (selected !== undefined && !base.some((item) => item.toolkit === selected.toolkit)) {
      return [selected, ...base]
    }
    return base
  }, [integrations, toolkit])

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanToolkit = toolkit.trim().toLowerCase()
    const cleanAction = action.trim()
    if (cleanName === "") {
      setError("Enter a task name.")
      return
    }
    if (cleanToolkit === "") {
      setError("Select or enter an MCP.")
      return
    }
    if (cleanAction === "") {
      setError("Select or enter an MCP action.")
      return
    }
    const paramsError = validateParamsJson(paramsJson)
    if (paramsError !== null) {
      setError(paramsError)
      return
    }
    setSubmitting(true)
    setError(null)
    botCreateTask(place, botId, {
      name: cleanName,
      toolkit: cleanToolkit,
      action: cleanAction,
      paramsJson: paramsJson.trim() === "" ? "{}" : paramsJson.trim(),
      scheduleSecs: Number.parseInt(scheduleSecs, 10) || 0,
      enabled,
    }).then(
      (created) => {
        setSubmitting(false)
        onCreated(created)
      },
      (failure: unknown) => {
        setSubmitting(false)
        setError(String(failure))
      },
    )
  }

  const selectedIntegration = integrations.find((item) => item.toolkit === toolkit)

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3.5"
      data-slot="create-task-form"
      onSubmit={handleSubmit}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">New automated task</span>
        <Button size="xs" type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Name</span>
          <Input
            className="h-8 text-xs"
            placeholder="Check open issues"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Schedule</span>
          <Select
            value={scheduleSecs}
            onValueChange={(next) => {
              if (typeof next === "string") setScheduleSecs(next)
            }}
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SCHEDULE_PRESETS.map((preset) => (
                <SelectItem key={preset.value} value={preset.value}>
                  {preset.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">MCP</span>
          {selectableIntegrations.length > 0 ? (
            <Select
              value={toolkit}
              onValueChange={(next) => {
                if (typeof next !== "string") return
                setToolkit(next)
                setAction("")
              }}
            >
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue placeholder="Choose MCP">
                  {selectedIntegration !== undefined ? selectedIntegration.label : toolkit}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {selectableIntegrations.map((item) => (
                  <SelectItem key={item.toolkit} value={item.toolkit}>
                    <span className="flex items-center gap-2">
                      <ProviderIcon label={item.label} logo={item.logo} size={15} toolkit={item.toolkit} />
                      <span>{item.label}</span>
                      {item.state === "connected" ? (
                        <span className="text-[10px] text-emerald-500">Connected</span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              className="h-8 text-xs"
              placeholder="github"
              value={toolkit}
              onChange={(event) => {
                setToolkit(event.target.value)
              }}
            />
          )}
        </div>

        <div className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>Action</span>
            {loadingActions ? <LoaderIcon animate loop size={11} /> : null}
          </span>
          {actions.length > 0 ? (
            <Select
              value={action}
              onValueChange={(next) => {
                if (typeof next === "string") setAction(next)
              }}
            >
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue placeholder="Choose action" />
              </SelectTrigger>
              <SelectContent>
                {actions.map((item) => (
                  <SelectItem key={item.slug} value={item.slug}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              className="h-8 font-mono text-xs"
              placeholder="GITHUB_LIST_ISSUES"
              value={action}
              onChange={(event) => {
                setAction(event.target.value)
              }}
            />
          )}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-muted-foreground">Parameters (JSON)</span>
        <Textarea
          className="min-h-14 font-mono text-xs"
          rows={2}
          value={paramsJson}
          onChange={(event) => {
            setParamsJson(event.target.value)
          }}
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Enabled immediately
        </label>

        <Button disabled={submitting} size="sm" type="submit">
          {submitting ? <LoaderIcon animate loop size={12} /> : null}
          Create task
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

export function TasksDialogBody({
  botName,
  overview,
  tasks,
  loading,
  loaded,
  loadError,
  actionError,
  creatingTask,
  busyTaskIds,
  onStartCreate,
  onRefresh,
  onToggleTask,
  onRunTask,
  onDeleteTask,
  createForm,
}: {
  botName: string
  overview: ComposioOverview | null
  tasks: readonly AutomatedTask[]
  loading: boolean
  loaded: boolean
  loadError: string | null
  actionError: string | null
  creatingTask: boolean
  busyTaskIds: ReadonlySet<number>
  onStartCreate: () => void
  onRefresh: () => void
  onToggleTask: (task: AutomatedTask, enabled: boolean) => void
  onRunTask: (task: AutomatedTask) => void
  onDeleteTask: (task: AutomatedTask) => void
  createForm?: React.ReactNode
}) {
  const sortedIntegrations = useMemo(
    () => sortIntegrations(overview?.integrations ?? []),
    [overview],
  )

  const integrationBySlug = useMemo(() => {
    const map = new Map<string, ComposioIntegration>()
    for (const item of sortedIntegrations) {
      map.set(item.toolkit, item)
    }
    return map
  }, [sortedIntegrations])

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-3 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <DialogTitle className="truncate text-sm font-semibold text-foreground">
            Automated tasks
          </DialogTitle>
          <Badge className="font-normal" variant="secondary">
            {botName}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!creatingTask ? (
            <Button
              disabled={overview !== null && !overview.configured}
              size="xs"
              type="button"
              onClick={onStartCreate}
            >
              New task
            </Button>
          ) : null}
          <Button
            disabled={loading}
            size="xs"
            type="button"
            variant="ghost"
            onClick={onRefresh}
          >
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
        {overview !== null && !overview.configured && loadError === null ? (
          <p className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
            Add your Composio API key in Connect MCPs to create and run automated tasks.
          </p>
        ) : null}

        {loadError !== null || actionError !== null ? (
          <p
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {actionError ?? loadError}
          </p>
        ) : null}

        {creatingTask ? createForm : null}

        {!loaded && loadError === null ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <LoaderIcon animate loop size={13} />
            Loading automated tasks...
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="table-fixed" data-slot="tasks-table">
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-[46%] sm:w-[30%]">Task</TableHead>
                  <TableHead className="hidden sm:table-cell sm:w-[22%]">MCP</TableHead>
                  <TableHead className="hidden md:table-cell md:w-[15%]">Schedule</TableHead>
                  <TableHead className="w-[24%] sm:w-[13%]">Status</TableHead>
                  <TableHead className="w-[30%] text-right sm:w-[20%]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell className="py-10 text-center text-xs whitespace-normal text-muted-foreground" colSpan={5}>
                      No automated tasks yet. Create one to run MCP actions on a schedule or manually.
                    </TableCell>
                  </TableRow>
                ) : (
                  tasks.map((task) => {
                    const busy = busyTaskIds.has(task.id)
                    const matched = integrationBySlug.get(task.toolkit)
                    const providerLabel = matched?.label ?? task.toolkit
                    return (
                      <TableRow key={task.id} data-task-id={String(task.id)}>
                        <TableCell className="whitespace-normal">
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="truncate text-xs font-medium text-foreground">{task.name}</span>
                            <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground sm:hidden">
                              <ProviderIcon
                                label={providerLabel}
                                logo={matched?.logo}
                                size={14}
                                toolkit={task.toolkit}
                              />
                              <span className="truncate">{providerLabel}</span>
                              <span>·</span>
                              <span className="shrink-0">{formatSchedule(task.scheduleSecs)}</span>
                            </div>
                            {task.lastOutput !== null && task.lastOutput.trim() !== "" ? (
                              <p className="line-clamp-2 font-mono text-[11px] text-muted-foreground">
                                {task.lastOutput}
                              </p>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <div className="flex min-w-0 items-center gap-2">
                            <ProviderIcon
                              label={providerLabel}
                              logo={matched?.logo}
                              size={18}
                              toolkit={task.toolkit}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs text-foreground">{providerLabel}</p>
                              <p className="truncate font-mono text-[10px] text-muted-foreground" title={task.action}>
                                {task.action}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-xs text-foreground">{formatSchedule(task.scheduleSecs)}</span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {formatRunTimestamp(task.lastRunMs)}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <TaskStatus status={busy ? "running" : task.lastStatus} />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <Switch
                              aria-label={`Enable ${task.name}`}
                              checked={task.enabled}
                              disabled={busy}
                              onCheckedChange={(checked) => {
                                onToggleTask(task, checked)
                              }}
                            />
                            <Button
                              disabled={busy}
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
  const [overview, setOverview] = useState<ComposioOverview | null>(null)
  const [tasks, setTasks] = useState<AutomatedTask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [creatingTask, setCreatingTask] = useState(false)
  const [busyTaskIds, setBusyTaskIds] = useState<ReadonlySet<number>>(() => new Set())

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [nextTasks, nextOverview] = await Promise.all([
        botTasks(place, bot.id),
        botComposioStatus(place, bot.id).catch(() => null),
      ])
      setTasks(nextTasks)
      if (nextOverview !== null) setOverview(nextOverview)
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
    Promise.all([
      botTasks(place, bot.id),
      botComposioStatus(place, bot.id).catch(() => null),
    ]).then(
      ([nextTasks, nextOverview]) => {
        if (!current) return
        setTasks(nextTasks)
        if (nextOverview !== null) setOverview(nextOverview)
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

  const sortedIntegrations = useMemo(
    () => sortIntegrations(overview?.integrations ?? []),
    [overview],
  )

  const setTaskBusy = (taskId: number, busy: boolean) => {
    setBusyTaskIds((previous) => {
      const next = new Set(previous)
      if (busy) next.add(taskId)
      else next.delete(taskId)
      return next
    })
  }

  const handleToggleTask = (task: AutomatedTask, enabled: boolean) => {
    setTaskBusy(task.id, true)
    setActionError(null)
    botUpdateTask(place, bot.id, task.id, {
      name: task.name,
      toolkit: task.toolkit,
      action: task.action,
      paramsJson: task.paramsJson,
      scheduleSecs: task.scheduleSecs,
      enabled,
    }).then(
      (updated) => {
        setTasks((previous) => previous.map((item) => (item.id === updated.id ? updated : item)))
        setTaskBusy(task.id, false)
      },
      (failure: unknown) => {
        setTaskBusy(task.id, false)
        setActionError(`Failed to update task: ${String(failure)}`)
      },
    )
  }

  const handleRunTask = (task: AutomatedTask) => {
    setTaskBusy(task.id, true)
    setActionError(null)
    botRunTask(place, bot.id, task.id).then(
      (updated) => {
        setTasks((previous) => previous.map((item) => (item.id === updated.id ? updated : item)))
        setTaskBusy(task.id, false)
        chatRevisionStore.set(chatRevisionStore.get() + 1)
      },
      (failure: unknown) => {
        setTaskBusy(task.id, false)
        setActionError(`Failed to run task: ${String(failure)}`)
      },
    )
  }

  const handleDeleteTask = (task: AutomatedTask) => {
    setTaskBusy(task.id, true)
    setActionError(null)
    botDeleteTask(place, bot.id, task.id).then(
      () => {
        setTasks((previous) => previous.filter((item) => item.id !== task.id))
        setTaskBusy(task.id, false)
      },
      (failure: unknown) => {
        setTaskBusy(task.id, false)
        setActionError(`Failed to delete task: ${String(failure)}`)
      },
    )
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
          createForm={
            <CreateTaskForm
              botId={bot.id}
              integrations={sortedIntegrations}
              place={place}
              onCancel={() => {
                setCreatingTask(false)
              }}
              onCreated={(created) => {
                setTasks((previous) => [created, ...previous])
                setCreatingTask(false)
              }}
            />
          }
          creatingTask={creatingTask}
          loadError={loadError}
          loaded={loaded}
          loading={loading}
          overview={overview}
          tasks={tasks}
          onDeleteTask={handleDeleteTask}
          onRefresh={() => {
            void refresh()
          }}
          onRunTask={handleRunTask}
          onStartCreate={() => {
            setCreatingTask(true)
          }}
          onToggleTask={handleToggleTask}
        />
      </DialogContent>
    </Dialog>
  )
}