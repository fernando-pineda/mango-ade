import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"

import { Alert, Button, Chip, Dialog, Dropdown, EmptyState, IconButton, Input, Panel, Table, Text, Textarea, ToggleSwitch } from "rift-ds"

import { useFieldId } from "@/lib/field-id"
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
import { LoadingRow, StateLabel } from "./composio-dialog"
import { ProviderIcon } from "./provider-icon"
import { chatRevisionStore } from "./store"

function TaskStatus({ status }: { status: TaskRunStatus }) {
  switch (status) {
    case "succeeded":
      return <StateLabel variant="positive">Completed</StateLabel>
    case "failed":
      return <StateLabel variant="error">Failed</StateLabel>
    case "running":
      return (
        <StateLabel busy variant="neutral">
          Running
        </StateLabel>
      )
    case "idle":
      return <StateLabel variant="neutral">Idle</StateLabel>
  }
}

const TASK_COLUMNS = [
  { key: "task", header: "Task", width: "30%", rowHeader: true },
  { key: "mcp", header: "MCP", width: "22%" },
  { key: "schedule", header: "Schedule", width: "15%" },
  { key: "status", header: "Status", width: "13%" },
  { key: "actions", header: "Actions", width: "20%", align: "end" as const },
]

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
  const fieldId = useFieldId()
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


  return (
    <Panel bordered padding="compact">
      <form className="flex flex-col gap-3" data-slot="create-task-form" onSubmit={handleSubmit}>
        <div className="flex items-center justify-between gap-2">
          <Text tier="paragraph-sm" weight="emphasis">
            New automated task
          </Text>
          <Button label="Cancel" size="compact" tone="neutral" variant="tertiary" onClick={onCancel} />
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Input id={fieldId("name")} label="Name" placeholder="Check open issues" size="compact" value={name} onValueChange={setName} />

          <Dropdown
            id={fieldId("schedule")}
            label="Schedule"
            options={SCHEDULE_PRESETS.map((preset) => ({ value: preset.value, label: preset.label }))}
            size="compact"
            value={scheduleSecs}
            onValueChange={setScheduleSecs}
          />

          {selectableIntegrations.length > 0 ? (
            <Dropdown
              id={fieldId("mcp")}
              label="MCP"
              options={selectableIntegrations.map((item) => ({
                value: item.toolkit,
                label: item.label,
                icon: <ProviderIcon label={item.label} logo={item.logo} size={15} toolkit={item.toolkit} />,
                trailing:
                  item.state === "connected" ? (
                    <Text as="span" tier="caption" tone="positive">
                      Connected
                    </Text>
                  ) : undefined,
              }))}
              placeholder="Choose MCP"
              size="compact"
              value={toolkit}
              onValueChange={(next) => {
                setToolkit(next)
                setAction("")
              }}
            />
          ) : (
            <Input id={fieldId("mcp")} label="MCP" placeholder="github" size="compact" value={toolkit} onValueChange={setToolkit} />
          )}

          {actions.length > 0 ? (
            <Dropdown
              helperText={loadingActions ? "Loading actions…" : undefined}
              id={fieldId("action")}
              label="Action"
              options={actions.map((item) => ({ value: item.slug, label: item.name }))}
              placeholder="Choose action"
              size="compact"
              value={action}
              onValueChange={setAction}
            />
          ) : (
            <Input
              helperText={loadingActions ? "Loading actions…" : undefined}
              id={fieldId("action")}
              label="Action"
              placeholder="GITHUB_LIST_ISSUES"
              size="compact"
              value={action}
              onValueChange={setAction}
            />
          )}
        </div>

        <Textarea id={fieldId("parameters-json")} label="Parameters (JSON)" rows={2} size="compact" value={paramsJson} onValueChange={setParamsJson} />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleSwitch checked={enabled} label="Enabled immediately" size="compact" onCheckedChange={setEnabled} />
          <Button label="Create task" loading={submitting} type="submit" />
        </div>

        {error !== null ? (
          <Text role="alert" tier="caption" tone="error">
            {error}
          </Text>
        ) : null}
      </form>
    </Panel>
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
  createForm?: ReactNode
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
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <Chip label={botName} size="compact" />
        <div className="flex shrink-0 items-center gap-1">
          {!creatingTask ? (
            <Button disabled={overview !== null && !overview.configured} label="New task" size="compact" onClick={onStartCreate} />
          ) : null}
          <Button label="Refresh" loading={loading} size="compact" tone="neutral" variant="tertiary" onClick={onRefresh} />
        </div>
      </div>

      {overview !== null && !overview.configured && loadError === null ? (
        <Alert description="Add your Composio API key in Connect MCPs to create and run automated tasks." role="note" size="compact" variant="neutral" />
      ) : null}

      {loadError !== null || actionError !== null ? (
        <Alert className="break-words" description={actionError ?? loadError} size="compact" variant="error" />
      ) : null}

      {creatingTask ? createForm : null}

      {!loaded && loadError === null ? (
        <LoadingRow>Loading automated tasks...</LoadingRow>
      ) : tasks.length === 0 ? (
        <EmptyState
          icon="schedule"
          size="compact"
          title="No automated tasks yet. Create one to run MCP actions on a schedule or manually."
          variant="bordered"
        />
      ) : (
        <Table
          bordered
          className="table-fixed"
          columns={TASK_COLUMNS}
          data-slot="tasks-table"
          rows={tasks.map((task) => {
            const busy = busyTaskIds.has(task.id)
            const matched = integrationBySlug.get(task.toolkit)
            const providerLabel = matched?.label ?? task.toolkit
            return {
              id: String(task.id),
              cells: {
                task: (
                  <div className="flex min-w-0 flex-col gap-1" data-task-id={String(task.id)}>
                    <Text tier="paragraph-sm" truncate weight="emphasis">
                      {task.name}
                    </Text>
                    {task.lastOutput !== null && task.lastOutput.trim() !== "" ? (
                      <Text lines={2} tier="code" tone="neutral">
                        {task.lastOutput}
                      </Text>
                    ) : null}
                  </div>
                ),
                mcp: (
                  <div className="flex min-w-0 items-center gap-2">
                    <ProviderIcon label={providerLabel} logo={matched?.logo} size={18} toolkit={task.toolkit} />
                    <div className="min-w-0 flex-1">
                      <Text tier="paragraph-sm" truncate>
                        {providerLabel}
                      </Text>
                      <Text tier="code" tone="neutral" title={task.action} truncate>
                        {task.action}
                      </Text>
                    </div>
                  </div>
                ),
                schedule: (
                  <div className="flex min-w-0 flex-col">
                    <Text tier="paragraph-sm" truncate>
                      {formatSchedule(task.scheduleSecs)}
                    </Text>
                    <Text tier="caption" tone="neutral" truncate>
                      {formatRunTimestamp(task.lastRunMs)}
                    </Text>
                  </div>
                ),
                status: <TaskStatus status={busy ? "running" : task.lastStatus} />,
                actions: (
                  <div className="inline-flex items-center justify-end gap-1">
                    <ToggleSwitch
                      checked={task.enabled}
                      disabled={busy}
                      label={`Enable ${task.name}`}
                      showLabel={false}
                      size="compact"
                      onCheckedChange={(checked) => {
                        onToggleTask(task, checked)
                      }}
                    />
                    <Button
                      disabled={busy}
                      label="Run"
                      size="compact"
                      variant="secondary"
                      onClick={() => {
                        onRunTask(task)
                      }}
                    />
                    <IconButton
                      disabled={busy}
                      icon="close"
                      label={`Delete ${task.name}`}
                      size="compact"
                      tone="destructive"
                      variant="tertiary"
                      onClick={() => {
                        onDeleteTask(task)
                      }}
                    />
                  </div>
                ),
              },
            }
          })}
          size="compact"
        />
      )}
    </div>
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
    <Dialog data-tasks-dialog="" open={open} size="lg" title="Automated tasks" onOpenChange={onOpenChange}>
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
    </Dialog>
  )
}