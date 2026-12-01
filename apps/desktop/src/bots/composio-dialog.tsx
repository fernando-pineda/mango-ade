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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { openUrl, type PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"

import {
  SCHEDULE_PRESETS,
  botComposioActions,
  botComposioConnect,
  botComposioStatus,
  botCreateTask,
  botDeleteTask,
  botRunTask,
  botTasks,
  botUpdateTask,
  formatRunTimestamp,
  formatSchedule,
  saveComposioVaultKey,
  sortIntegrations,
  validateParamsJson,
  type AutomatedTask,
  type ComposioActionInfo,
  type ComposioConnectionState,
  type ComposioIntegration,
  type ComposioOverview,
  type TaskRunStatus,
} from "./composio-tasks"
import type { Bot } from "./ipc"
import { ProviderIcon } from "./provider-icon"
import { chatRevisionStore } from "./store"

const OAUTH_POLL_INTERVAL_MS = 3000
const PAGE_SIZE = 12

type DialogTab = "mcps" | "tasks"
type McpFilter = "all" | "connected"

function ConnectionStatus({ state }: { state: ComposioConnectionState }) {
  switch (state) {
    case "connected":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Conectado
        </span>
      )
    case "pending":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-amber-400">
          <LoaderIcon animate loop size={11} />
          Pendiente
        </span>
      )
    case "disconnected":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          Disponible
        </span>
      )
  }
}

function TaskStatus({ status }: { status: TaskRunStatus }) {
  switch (status) {
    case "succeeded":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Completada
        </span>
      )
    case "failed":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
          <span className="size-1.5 rounded-full bg-destructive" />
          Error
        </span>
      )
    case "running":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderIcon animate loop size={11} />
          Ejecutando
        </span>
      )
    case "idle":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          Sin ejecutar
        </span>
      )
  }
}

function InlineVaultKeyForm({
  entryName,
  configured,
  onSave,
  onCancel,
}: {
  entryName: string
  configured: boolean
  onSave: (apiKey: string) => Promise<void>
  onCancel?: () => void
}) {
  const [apiKey, setApiKey] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = apiKey.trim()
    if (trimmed === "") {
      setError("Ingresa tu API key de Composio.")
      return
    }
    setSaving(true)
    setError(null)
    onSave(trimmed).then(
      () => {
        setApiKey("")
        setSaving(false)
      },
      (failure: unknown) => {
        setSaving(false)
        setError(String(failure))
      },
    )
  }

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2.5"
      data-slot="composio-vault-setup"
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-foreground">
            {configured ? "Actualizar API key de Composio" : "API key de Composio"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            Se guarda en Mango Vault bajo <span className="font-mono text-foreground/80">{entryName}</span>.
          </p>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 sm:w-72">
          <Input
            aria-label="Composio API key"
            autoComplete="off"
            className="h-8 text-xs"
            disabled={saving}
            placeholder="ak_..."
            type="password"
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value)
            }}
          />
          <Button
            className="shrink-0"
            disabled={saving || apiKey.trim() === ""}
            size="sm"
            type="submit"
          >
            {saving ? <LoaderIcon animate loop size={12} /> : null}
            Guardar
          </Button>
          {onCancel !== undefined ? (
            <Button className="shrink-0" size="sm" type="button" variant="ghost" onClick={onCancel}>
              Cancelar
            </Button>
          ) : null}
        </div>
      </div>

      {error !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  )
}

function CreateTaskForm({
  place,
  botId,
  integrations,
  initialToolkit,
  onCreated,
  onCancel,
}: {
  place: PlaceId
  botId: number
  integrations: readonly ComposioIntegration[]
  initialToolkit: string
  onCreated: (task: AutomatedTask) => void
  onCancel: () => void
}) {
  const defaultToolkit =
    initialToolkit !== ""
      ? initialToolkit
      : (integrations.find((item) => item.state === "connected")?.toolkit ?? integrations[0]?.toolkit ?? "")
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
      setError("Escribe un nombre para la tarea.")
      return
    }
    if (cleanToolkit === "") {
      setError("Selecciona o escribe un MCP.")
      return
    }
    if (cleanAction === "") {
      setError("Selecciona o escribe la acción MCP.")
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
        <span className="text-xs font-medium text-foreground">Nueva tarea automatizada</span>
        <Button size="xs" type="button" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Nombre</span>
          <Input
            className="h-8 text-xs"
            placeholder="Revisar issues abiertos"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Frecuencia</span>
          <Select
            value={scheduleSecs}
            onValueChange={(next) => {
              if (typeof next === "string") setScheduleSecs(next)
            }}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue>
                {SCHEDULE_PRESETS.find((preset) => preset.value === scheduleSecs)?.label ?? scheduleSecs}
              </SelectValue>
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
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">MCP</span>
          {selectableIntegrations.length > 0 ? (
            <Select
              value={toolkit}
              onValueChange={(next) => {
                if (typeof next === "string") {
                  setToolkit(next)
                  setAction("")
                }
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Selecciona un MCP">
                  {selectedIntegration !== undefined ? (
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <ProviderIcon
                        label={selectedIntegration.label}
                        logo={selectedIntegration.logo}
                        size={16}
                        toolkit={selectedIntegration.toolkit}
                      />
                      <span className="truncate">{selectedIntegration.label}</span>
                    </span>
                  ) : (
                    toolkit
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {selectableIntegrations.map((item) => (
                  <SelectItem key={item.toolkit} value={item.toolkit}>
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <ProviderIcon label={item.label} logo={item.logo} size={16} toolkit={item.toolkit} />
                      <span className="truncate">{item.label}</span>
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
        </label>

        <label className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            Acción MCP
            {loadingActions ? <LoaderIcon animate loop size={11} /> : null}
          </span>
          {actions.length > 0 ? (
            <Select
              value={action}
              onValueChange={(next) => {
                if (typeof next === "string") setAction(next)
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Selecciona una acción" />
              </SelectTrigger>
              <SelectContent>
                {actions.map((item) => (
                  <SelectItem key={item.slug} value={item.slug}>
                    {item.slug}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              className="h-8 text-xs"
              placeholder="GITHUB_LIST_ISSUES"
              value={action}
              onChange={(event) => {
                setAction(event.target.value)
              }}
            />
          )}
        </label>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-muted-foreground">Parámetros (JSON)</span>
        <Textarea
          className="font-mono text-xs"
          placeholder='{"owner": "org", "repo": "app"}'
          rows={2}
          value={paramsJson}
          onChange={(event) => {
            setParamsJson(event.target.value)
          }}
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Activar programación automática
        </label>
        <div className="flex items-center gap-1.5">
          <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button disabled={submitting} size="sm" type="submit">
            {submitting ? <LoaderIcon animate loop size={12} /> : null}
            Crear tarea
          </Button>
        </div>
      </div>

      {error !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  )
}

export function ComposioDialog({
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
  const [tab, setTab] = useState<DialogTab>("mcps")
  const [overview, setOverview] = useState<ComposioOverview | null>(null)
  const [tasks, setTasks] = useState<AutomatedTask[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState<McpFilter>("all")
  const [page, setPage] = useState(1)
  const [showKeyForm, setShowKeyForm] = useState(false)
  const [connectingToolkit, setConnectingToolkit] = useState<string | null>(null)
  const [pollingToolkit, setPollingToolkit] = useState<string | null>(null)
  const [creatingTask, setCreatingTask] = useState(false)
  const [taskDraftToolkit, setTaskDraftToolkit] = useState("")
  const [busyTaskIds, setBusyTaskIds] = useState<ReadonlySet<number>>(() => new Set())

  const applyLoaded = useCallback((nextOverview: ComposioOverview, nextTasks: AutomatedTask[]) => {
    setOverview(nextOverview)
    setTasks(nextTasks)
    setLoadError(null)
    setPollingToolkit((current) => {
      if (current === null) return null
      const matched = nextOverview.integrations.find((item) => item.toolkit === current)
      return matched?.state === "connected" ? null : current
    })
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [nextOverview, nextTasks] = await Promise.all([
        botComposioStatus(place, bot.id),
        botTasks(place, bot.id),
      ])
      applyLoaded(nextOverview, nextTasks)
    } catch (failure) {
      setLoadError(String(failure))
    } finally {
      setLoading(false)
    }
  }, [place, bot.id, applyLoaded])

  useEffect(() => {
    if (!open) return
    let current = true
    Promise.all([botComposioStatus(place, bot.id), botTasks(place, bot.id)]).then(
      ([nextOverview, nextTasks]) => {
        if (current) applyLoaded(nextOverview, nextTasks)
      },
      (failure: unknown) => {
        if (current) setLoadError(String(failure))
      },
    )
    return () => {
      current = false
    }
  }, [open, place, bot.id, applyLoaded])

  useEffect(() => {
    if (!open || pollingToolkit === null) return
    const timer = setInterval(() => {
      void refresh()
    }, OAUTH_POLL_INTERVAL_MS)
    return () => {
      clearInterval(timer)
    }
  }, [open, pollingToolkit, refresh])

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

  const connectedCount = useMemo(
    () => sortedIntegrations.filter((item) => item.state === "connected").length,
    [sortedIntegrations],
  )

  const filteredIntegrations = useMemo(() => {
    const byFilter =
      filter === "connected"
        ? sortedIntegrations.filter((item) => item.state === "connected" || item.state === "pending")
        : sortedIntegrations
    const query = search.trim().toLowerCase()
    if (query === "") return byFilter
    return byFilter.filter(
      (item) =>
        item.label.toLowerCase().includes(query) ||
        item.toolkit.toLowerCase().includes(query) ||
        (item.category?.toLowerCase().includes(query) ?? false) ||
        item.detectedFrom.some((origin) => origin.toLowerCase().includes(query)),
    )
  }, [sortedIntegrations, filter, search])

  const totalPages = Math.max(1, Math.ceil(filteredIntegrations.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageStart = (safePage - 1) * PAGE_SIZE
  const visibleIntegrations = useMemo(
    () => filteredIntegrations.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredIntegrations, pageStart],
  )

  const handleSaveKey = async (apiKey: string) => {
    const entryName = overview?.vaultEntry ?? "composio"
    await saveComposioVaultKey(place, entryName, apiKey)
    setShowKeyForm(false)
    await refresh()
  }

  const handleConnect = (toolkit: string) => {
    const slug = toolkit.trim().toLowerCase()
    if (slug === "") return
    setConnectingToolkit(slug)
    setActionError(null)
    botComposioConnect(place, bot.id, slug)
      .then((link) => openUrl(link.redirectUrl).then(() => link))
      .then(
        (link) => {
          setConnectingToolkit(null)
          setPollingToolkit(link.toolkit)
          void refresh()
        },
        (failure: unknown) => {
          setConnectingToolkit(null)
          setActionError(`No se pudo iniciar OAuth para ${slug}: ${String(failure)}`)
        },
      )
  }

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
        setActionError(`No se pudo actualizar la tarea: ${String(failure)}`)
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
        setActionError(`No se pudo ejecutar la tarea: ${String(failure)}`)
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
        setActionError(`No se pudo eliminar la tarea: ${String(failure)}`)
      },
    )
  }

  const openTaskCreatorFor = (toolkit: string) => {
    setTaskDraftToolkit(toolkit)
    setCreatingTask(true)
    setTab("tasks")
  }

  const trimmedSearchSlug = search
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] w-[calc(100%-1.5rem)] max-w-3xl flex-col overflow-hidden p-0"
        data-composio-dialog=""
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-3 sm:px-5 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="truncate text-sm font-semibold text-foreground">
              MCPs
            </DialogTitle>
            <Badge className="font-normal" variant="secondary">
              {bot.spec.name}
            </Badge>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {overview?.configured ? (
              <Button
                size="xs"
                type="button"
                variant="ghost"
                onClick={() => {
                  setShowKeyForm((current) => !current)
                }}
              >
                API key
              </Button>
            ) : null}
            <Button
              disabled={loading}
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => {
                void refresh()
              }}
            >
              {loading ? <LoaderIcon animate loop size={12} /> : null}
              Actualizar
            </Button>
            <DialogClose
              render={
                <Button aria-label="Cerrar" size="icon-sm" type="button" variant="ghost">
                  <XIcon size={14} />
                </Button>
              }
            />
          </div>
        </div>

        <Tabs
          className="flex min-h-0 flex-1 flex-col gap-0"
          orientation="horizontal"
          value={tab}
          onValueChange={(next: unknown) => {
            if (next === "mcps" || next === "tasks") setTab(next)
          }}
        >
          <div className="flex flex-col gap-2.5 border-b border-border px-3.5 py-2.5 sm:px-5 sm:py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList className="inline-flex h-8 w-fit flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                <TabsTrigger
                  className="h-7 w-auto rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-transparent data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                  value="mcps"
                >
                  MCPs
                  <span className="ml-1 text-[11px] tabular-nums text-muted-foreground">
                    {connectedCount > 0 ? `${String(connectedCount)}/${String(sortedIntegrations.length)}` : String(sortedIntegrations.length)}
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  className="h-7 w-auto rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-transparent data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                  value="tasks"
                >
                  Tareas
                  <span className="ml-1 text-[11px] tabular-nums text-muted-foreground">
                    {String(tasks.length)}
                  </span>
                </TabsTrigger>
              </TabsList>

              {tab === "tasks" && !creatingTask ? (
                <Button
                  disabled={!(overview?.configured ?? false)}
                  size="sm"
                  type="button"
                  onClick={() => {
                    setTaskDraftToolkit("")
                    setCreatingTask(true)
                  }}
                >
                  Nueva tarea
                </Button>
              ) : null}
            </div>

            {overview !== null && (!overview.configured || showKeyForm) ? (
              <InlineVaultKeyForm
                configured={overview.configured}
                entryName={overview.vaultEntry}
                onCancel={overview.configured ? () => { setShowKeyForm(false) } : undefined}
                onSave={handleSaveKey}
              />
            ) : null}

            {pollingToolkit !== null ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                data-slot="oauth-polling"
              >
                <span className="flex items-center gap-2">
                  <LoaderIcon animate loop size={12} />
                  <span>
                    Esperando autorización OAuth para{" "}
                    <span className="font-mono text-foreground">{pollingToolkit}</span>
                  </span>
                </span>
                <Button
                  size="xs"
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void refresh()
                  }}
                >
                  Verificar
                </Button>
              </div>
            ) : null}

            {loadError !== null || actionError !== null || (overview?.error ?? null) !== null ? (
              <p
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                role="alert"
              >
                {actionError ?? loadError ?? overview?.error}
              </p>
            ) : null}
          </div>

          <TabsContent className="flex min-h-0 flex-1 flex-col overflow-hidden" value="mcps">
            <div className="flex flex-wrap items-center gap-2 px-3.5 pt-2.5 pb-2 sm:px-5 sm:pt-3 sm:pb-2.5">
              <Input
                aria-label="Buscar MCP"
                className="h-8 min-w-[180px] flex-1 text-xs"
                placeholder="Buscar MCP por nombre, slug o categoría..."
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
              />
              <div className="flex shrink-0 items-center gap-1 rounded-lg border border-border p-0.5">
                <Button
                  className={cn("h-6 px-2 text-xs", filter === "all" ? "bg-muted text-foreground" : "text-muted-foreground")}
                  size="xs"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setFilter("all")
                    setPage(1)
                  }}
                >
                  Todos ({sortedIntegrations.length})
                </Button>
                <Button
                  className={cn("h-6 px-2 text-xs", filter === "connected" ? "bg-muted text-foreground" : "text-muted-foreground")}
                  size="xs"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setFilter("connected")
                    setPage(1)
                  }}
                >
                  Conectados ({connectedCount})
                </Button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-3 sm:px-5">
              {overview === null && loadError === null ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                  <LoaderIcon animate loop size={13} />
                  Cargando catálogo de MCPs...
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                  <Table className="table-fixed" data-slot="mcps-table">
                    <TableHeader>
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableHead className="w-[62%] sm:w-[52%]">Proveedor</TableHead>
                        <TableHead className="hidden sm:table-cell sm:w-[20%]">Estado</TableHead>
                        <TableHead className="w-[38%] text-right sm:w-[28%]">Acción</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleIntegrations.length === 0 ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell className="py-8 text-center whitespace-normal" colSpan={3}>
                            <div className="flex flex-col items-center gap-2.5 text-xs text-muted-foreground">
                              <span>
                                {search.trim() !== ""
                                  ? `Sin resultados para "${search.trim()}".`
                                  : filter === "connected"
                                    ? "Este bot aún no tiene MCPs conectados."
                                    : "Configura tu API key de Composio para cargar el catálogo de MCPs."}
                              </span>
                              {trimmedSearchSlug !== "" && (overview?.configured ?? false) ? (
                                <Button
                                  disabled={connectingToolkit === trimmedSearchSlug}
                                  size="xs"
                                  type="button"
                                  variant="outline"
                                  onClick={() => {
                                    handleConnect(trimmedSearchSlug)
                                  }}
                                >
                                  Conectar "{trimmedSearchSlug}" por OAuth
                                </Button>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : (
                        visibleIntegrations.map((integration) => {
                          const isConnecting = connectingToolkit === integration.toolkit
                          const secondaryMeta = integration.category ?? integration.toolkit
                          return (
                            <TableRow
                              key={integration.toolkit}
                              data-state={integration.state === "connected" ? "selected" : undefined}
                              data-toolkit={integration.toolkit}
                            >
                              <TableCell className="whitespace-normal">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <ProviderIcon
                                    label={integration.label}
                                    logo={integration.logo}
                                    size={22}
                                    toolkit={integration.toolkit}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate text-xs font-medium text-foreground">
                                        {integration.label}
                                      </span>
                                      {integration.detectedFrom.length > 0 ? (
                                        <span className="shrink-0 rounded border border-border px-1 py-0 text-[10px] text-muted-foreground">
                                          Local
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                                      <span className="truncate">{secondaryMeta}</span>
                                      {integration.state !== "disconnected" ? (
                                        <span className="shrink-0 sm:hidden">
                                          · {integration.state === "connected" ? "Conectado" : "Pendiente"}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell className="hidden sm:table-cell">
                                <ConnectionStatus state={integration.state} />
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {integration.state === "connected" ? (
                                    <>
                                      <Button
                                        className="hidden sm:inline-flex"
                                        size="xs"
                                        type="button"
                                        variant="ghost"
                                        onClick={() => {
                                          openTaskCreatorFor(integration.toolkit)
                                        }}
                                      >
                                        Tarea
                                      </Button>
                                      <Button
                                        disabled={!(overview?.configured ?? false) || isConnecting}
                                        size="xs"
                                        type="button"
                                        variant="outline"
                                        onClick={() => {
                                          handleConnect(integration.toolkit)
                                        }}
                                      >
                                        {isConnecting ? <LoaderIcon animate loop size={11} /> : null}
                                        Reconectar
                                      </Button>
                                    </>
                                  ) : (
                                    <Button
                                      disabled={!(overview?.configured ?? false) || isConnecting}
                                      size="xs"
                                      type="button"
                                      variant={integration.state === "pending" ? "secondary" : "outline"}
                                      onClick={() => {
                                        handleConnect(integration.toolkit)
                                      }}
                                    >
                                      {isConnecting ? <LoaderIcon animate loop size={11} /> : null}
                                      {integration.state === "pending" ? "Reabrir" : "Conectar"}
                                    </Button>
                                  )}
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

            {filteredIntegrations.length > 0 ? (
              <div
                className="flex items-center justify-between gap-2 border-t border-border px-3.5 py-2.5 text-xs text-muted-foreground sm:px-5"
                data-slot="mcps-pagination"
              >
                <span className="tabular-nums">
                  {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filteredIntegrations.length)} de{" "}
                  {filteredIntegrations.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    disabled={safePage <= 1}
                    size="xs"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPage((current) => Math.max(1, current - 1))
                    }}
                  >
                    Anterior
                  </Button>
                  <span className="px-1.5 tabular-nums text-foreground">
                    {safePage} / {totalPages}
                  </span>
                  <Button
                    disabled={safePage >= totalPages}
                    size="xs"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPage((current) => Math.min(totalPages, current + 1))
                    }}
                  >
                    Siguiente
                  </Button>
                </div>
              </div>
            ) : null}
          </TabsContent>

          <TabsContent className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3 sm:px-5" value="tasks">
            {creatingTask ? (
              <CreateTaskForm
                botId={bot.id}
                initialToolkit={taskDraftToolkit}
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
            ) : null}

            <div className="overflow-hidden rounded-lg border border-border">
              <Table className="table-fixed" data-slot="tasks-table">
                <TableHeader>
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableHead className="w-[46%] sm:w-[30%]">Tarea</TableHead>
                    <TableHead className="hidden sm:table-cell sm:w-[22%]">MCP</TableHead>
                    <TableHead className="hidden md:table-cell md:w-[15%]">Frecuencia</TableHead>
                    <TableHead className="w-[24%] sm:w-[13%]">Estado</TableHead>
                    <TableHead className="w-[30%] text-right sm:w-[20%]">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tasks.length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell className="py-10 text-center text-xs whitespace-normal text-muted-foreground" colSpan={5}>
                        Sin tareas automatizadas. Crea una para ejecutar acciones MCP en horario o manualmente.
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
                                aria-label={`Activar ${task.name}`}
                                checked={task.enabled}
                                disabled={busy}
                                onCheckedChange={(checked) => {
                                  handleToggleTask(task, checked)
                                }}
                              />
                              <Button
                                className="px-2"
                                disabled={busy}
                                size="xs"
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  handleRunTask(task)
                                }}
                              >
                                {busy ? <LoaderIcon animate loop size={11} /> : null}
                                Ejecutar
                              </Button>
                              <Button
                                aria-label={`Eliminar ${task.name}`}
                                className="px-1.5 text-muted-foreground hover:text-destructive"
                                disabled={busy}
                                size="xs"
                                type="button"
                                variant="ghost"
                                onClick={() => {
                                  handleDeleteTask(task)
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
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}