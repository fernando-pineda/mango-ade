import { AnimatePresence, motion } from "motion/react"
import { useCallback, useEffect, useMemo, useState } from "react"

import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { CircleCheckIcon } from "@/components/animate-ui/icons/circle-check"
import { CircleXIcon } from "@/components/animate-ui/icons/circle-x"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import { SendIcon } from "@/components/animate-ui/icons/send"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { HaloSegmented } from "@/components/ui/halo-segmented"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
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
  validateParamsJson,
  type AutomatedTask,
  type ComposioActionInfo,
  type ComposioConnectionState,
  type ComposioIntegration,
  type ComposioOverview,
  type TaskRunStatus,
} from "./composio-tasks"
import type { Bot } from "./ipc"
import { chatRevisionStore } from "./store"

const OAUTH_POLL_INTERVAL_MS = 3000

type DialogTab = "mcps" | "tasks"

function connectionBadge(state: ComposioConnectionState) {
  switch (state) {
    case "connected":
      return (
        <Badge className="border-emerald-500/30 bg-emerald-500/15 text-emerald-400" variant="outline">
          <CircleCheckIcon size={12} />
          Conectado
        </Badge>
      )
    case "pending":
      return (
        <Badge className="border-amber-500/30 bg-amber-500/15 text-amber-400" variant="outline">
          <LoaderIcon animate loop size={12} />
          Pendiente
        </Badge>
      )
    case "disconnected":
      return (
        <Badge className="text-muted-foreground" variant="outline">
          Sin conectar
        </Badge>
      )
  }
}

function taskStatusBadge(status: TaskRunStatus) {
  switch (status) {
    case "succeeded":
      return (
        <Badge className="border-emerald-500/30 bg-emerald-500/15 text-emerald-400" variant="outline">
          <CircleCheckIcon size={12} />
          Completada
        </Badge>
      )
    case "failed":
      return (
        <Badge variant="destructive">
          <CircleXIcon size={12} />
          Error
        </Badge>
      )
    case "running":
      return (
        <Badge className="border-sky-500/30 bg-sky-500/15 text-sky-400" variant="outline">
          <LoaderIcon animate loop size={12} />
          Ejecutando
        </Badge>
      )
    case "idle":
      return (
        <Badge className="text-muted-foreground" variant="outline">
          Sin ejecutar
        </Badge>
      )
  }
}

function VaultKeyBanner({
  entryName,
  configured,
  onSave,
}: {
  entryName: string
  configured: boolean
  onSave: (apiKey: string) => Promise<void>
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
    <motion.form
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3.5"
      data-slot="composio-vault-setup"
      exit={{ opacity: 0, y: -6 }}
      initial={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.18 }}
      onSubmit={handleSubmit}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
          <KeyIcon size={15} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-foreground">
            {configured ? "Actualizar API key de Composio en Vault" : "Configura tu API key de Composio"}
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {configured
              ? `Se guardará de forma segura en Mango Vault bajo "${entryName}".`
              : `No encontramos la entrada "${entryName}" en Mango Vault. Guárdala aquí para autorizar MCPs por OAuth y ejecutar tareas automatizadas.`}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          aria-label="Composio API key"
          autoComplete="off"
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
          {saving ? <LoaderIcon animate loop size={13} /> : <KeyIcon size={13} />}
          Guardar en Vault
        </Button>
      </div>

      {error !== null ? (
        <p className="text-[12px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </motion.form>
  )
}

function IntegrationRow({
  integration,
  configured,
  connecting,
  polling,
  onConnect,
  onCreateTask,
}: {
  integration: ComposioIntegration
  configured: boolean
  connecting: boolean
  polling: boolean
  onConnect: (toolkit: string) => void
  onCreateTask: (toolkit: string) => void
}) {
  const connected = integration.state === "connected"
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-card/60 p-3 transition-colors hover:border-border sm:flex-row sm:items-center sm:justify-between"
      data-integration={integration.toolkit}
      initial={{ opacity: 0, y: 4 }}
      transition={{ duration: 0.16 }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">{integration.label}</span>
          <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{integration.toolkit}</code>
          {connectionBadge(polling ? "pending" : integration.state)}
        </div>
        {integration.detectedFrom.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {integration.detectedFrom.map((origin) => (
              <Badge key={origin} className="bg-primary/10 text-[11px] text-primary" variant="secondary">
                Detectado: {origin}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {connected ? (
          <Button
            size="sm"
            type="button"
            variant="secondary"
            onClick={() => {
              onCreateTask(integration.toolkit)
            }}
          >
            <PlusIcon size={13} />
            Crear tarea
          </Button>
        ) : null}
        <Button
          disabled={!configured || connecting}
          size="sm"
          type="button"
          variant={connected ? "outline" : "default"}
          onClick={() => {
            onConnect(integration.toolkit)
          }}
        >
          {connecting ? <LoaderIcon animate loop size={13} /> : <GlobeIcon size={13} />}
          {connected ? "Reconectar" : "Conectar"}
        </Button>
      </div>
    </motion.div>
  )
}

function TaskRow({
  task,
  busy,
  onToggle,
  onRun,
  onDelete,
}: {
  task: AutomatedTask
  busy: boolean
  onToggle: (task: AutomatedTask, enabled: boolean) => void
  onRun: (task: AutomatedTask) => void
  onDelete: (task: AutomatedTask) => void
}) {
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-card/60 p-3"
      data-task-id={String(task.id)}
      initial={{ opacity: 0, y: 4 }}
      transition={{ duration: 0.16 }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">{task.name}</span>
            {taskStatusBadge(busy ? "running" : task.lastStatus)}
            <Badge className="text-[11px]" variant="secondary">
              {formatSchedule(task.scheduleSecs)}
            </Badge>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <code className="rounded bg-muted px-1.5 py-0.5 text-foreground/80">{task.toolkit}</code>
            <span>·</span>
            <code className="rounded bg-muted px-1.5 py-0.5 text-foreground/80">{task.action}</code>
            <span>·</span>
            <span>Última ejecución: {formatRunTimestamp(task.lastRunMs)}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Switch
            aria-label={`Activar ${task.name}`}
            checked={task.enabled}
            disabled={busy}
            onCheckedChange={(checked) => {
              onToggle(task, checked)
            }}
          />
          <Button
            disabled={busy}
            size="sm"
            type="button"
            variant="secondary"
            onClick={() => {
              onRun(task)
            }}
          >
            {busy ? <LoaderIcon animate loop size={13} /> : <SendIcon size={13} />}
            Ejecutar ahora
          </Button>
          <Button
            aria-label={`Eliminar ${task.name}`}
            disabled={busy}
            size="icon-sm"
            title="Eliminar tarea"
            type="button"
            variant="ghost"
            onClick={() => {
              onDelete(task)
            }}
          >
            <Trash2Icon size={14} />
          </Button>
        </div>
      </div>

      {task.lastOutput !== null && task.lastOutput.trim() !== "" ? (
        <pre className="max-h-28 overflow-auto rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {task.lastOutput}
        </pre>
      ) : null}
    </motion.div>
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
  const defaultToolkit = initialToolkit !== "" ? initialToolkit : (integrations.find((item) => item.state === "connected")?.toolkit ?? integrations[0]?.toolkit ?? "")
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
        setAction((previous) => (previous.trim() !== "" ? previous : (loaded[0]?.slug ?? "")))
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

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const paramsError = validateParamsJson(paramsJson)
    if (paramsError !== null) {
      setError(paramsError)
      return
    }
    if (name.trim() === "" || toolkit.trim() === "" || action.trim() === "") {
      setError("Completa nombre, MCP y acción.")
      return
    }
    setSubmitting(true)
    setError(null)
    botCreateTask(place, botId, {
      name: name.trim(),
      toolkit: toolkit.trim(),
      action: action.trim(),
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
    <motion.form
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card/80 p-3.5"
      data-slot="create-task-form"
      exit={{ opacity: 0, y: -6 }}
      initial={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.18 }}
      onSubmit={handleSubmit}
    >
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-medium">Nueva tarea automatizada</span>
        <Button size="icon-sm" type="button" variant="ghost" onClick={onCancel}>
          <XIcon size={14} />
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">Nombre</span>
          <Input
            placeholder="Revisar PRs abiertos"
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
            <SelectTrigger>
              <SelectValue>{SCHEDULE_PRESETS.find((preset) => preset.value === scheduleSecs)?.label ?? scheduleSecs}</SelectValue>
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

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">MCP / Toolkit</span>
          {integrations.length > 0 ? (
            <Select
              value={toolkit}
              onValueChange={(next) => {
                if (typeof next === "string") {
                  setToolkit(next)
                  setAction("")
                }
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Selecciona un MCP">
                  {(() => {
                    const selected = integrations.find((item) => item.toolkit === toolkit)
                    return selected === undefined ? toolkit : `${selected.label} (${selected.state === "connected" ? "Conectado" : selected.toolkit})`
                  })()}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {integrations.map((item) => (
                  <SelectItem key={item.toolkit} value={item.toolkit}>
                    {item.label} ({item.state === "connected" ? "Conectado" : item.toolkit})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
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
              <SelectTrigger>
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
          className="font-mono text-[12px]"
          placeholder='{"owner": "org", "repo": "app"}'
          rows={3}
          value={paramsJson}
          onChange={(event) => {
            setParamsJson(event.target.value)
          }}
        />
      </label>

      <div className="flex items-center justify-between pt-1">
        <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Activar programación automática
        </label>
        <div className="flex items-center gap-2">
          <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button disabled={submitting} size="sm" type="submit">
            {submitting ? <LoaderIcon animate loop size={13} /> : <PlusIcon size={13} />}
            Crear tarea
          </Button>
        </div>
      </div>

      {error !== null ? (
        <p className="text-[12px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </motion.form>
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
  const [customToolkit, setCustomToolkit] = useState("")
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

  const filteredIntegrations = useMemo(() => {
    const items = overview?.integrations ?? []
    const query = search.trim().toLowerCase()
    if (query === "") return items
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(query) ||
        item.toolkit.toLowerCase().includes(query) ||
        item.detectedFrom.some((origin) => origin.toLowerCase().includes(query)),
    )
  }, [overview, search])

  const connectedCount = useMemo(
    () => (overview?.integrations ?? []).filter((item) => item.state === "connected").length,
    [overview],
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
          setCustomToolkit("")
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden p-0"
        data-composio-dialog=""
      >
        <div className="flex items-center justify-between gap-3 border-b border-border/80 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <BlocksIcon size={17} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <DialogTitle className="truncate text-[15px]">Conectar MCPs</DialogTitle>
                <Badge variant="secondary">{bot.spec.name}</Badge>
              </div>
              <p className="truncate text-[12px] text-muted-foreground">
                Autoriza integraciones por OAuth en Composio y programa tareas automatizadas.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {overview?.configured ? (
              <Button
                aria-label="Configurar API key de Composio"
                size="icon-sm"
                title="Actualizar API key de Composio"
                type="button"
                variant="ghost"
                onClick={() => {
                  setShowKeyForm((current) => !current)
                }}
              >
                <KeyIcon size={14} />
              </Button>
            ) : null}
            <Button
              aria-label="Actualizar estado"
              disabled={loading}
              size="icon-sm"
              title="Actualizar"
              type="button"
              variant="ghost"
              onClick={() => {
                void refresh()
              }}
            >
              <RefreshCwIcon animate={loading} size={14} />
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

        <div className="flex flex-col gap-3 border-b border-border/60 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <HaloSegmented
              items={[
                { value: "mcps", label: `MCPs y OAuth (${String(connectedCount)})` },
                { value: "tasks", label: `Tareas automatizadas (${String(tasks.length)})` },
              ]}
              value={tab}
              onValueChange={(next) => {
                if (next === "mcps" || next === "tasks") setTab(next)
              }}
            />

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
                <PlusIcon size={13} />
                Nueva tarea
              </Button>
            ) : null}
          </div>

          <AnimatePresence>
            {overview !== null && (!overview.configured || showKeyForm) ? (
              <VaultKeyBanner
                configured={overview.configured}
                entryName={overview.vaultEntry}
                onSave={handleSaveKey}
              />
            ) : null}
          </AnimatePresence>

          <AnimatePresence>
            {pollingToolkit !== null ? (
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/[0.08] px-3.5 py-2.5 text-[12px]"
                data-slot="composio-oauth-polling"
                exit={{ opacity: 0, y: -4 }}
                initial={{ opacity: 0, y: -4 }}
              >
                <div className="flex items-center gap-2 text-sky-300">
                  <LoaderIcon animate loop size={14} />
                  <span>
                    Autoriza <strong>{pollingToolkit}</strong> en tu navegador. Verificando conexión…
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      void refresh()
                    }}
                  >
                    Verificar ahora
                  </Button>
                  <Button
                    size="xs"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setPollingToolkit(null)
                    }}
                  >
                    Detener
                  </Button>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {loadError !== null || actionError !== null || overview?.error ? (
            <div
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
              role="alert"
            >
              <TriangleAlertIcon className="mt-0.5 shrink-0" size={14} />
              <span className="min-w-0 flex-1 break-words">
                {actionError ?? loadError ?? overview?.error}
              </span>
            </div>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <AnimatePresence mode="wait">
            {tab === "mcps" ? (
              <motion.div
                key="mcps"
                animate={{ opacity: 1, x: 0 }}
                className="flex flex-col gap-3"
                exit={{ opacity: 0, x: -8 }}
                initial={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.16 }}
              >
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <SearchIcon
                      className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                      size={14}
                    />
                    <Input
                      aria-label="Filtrar MCPs"
                      className="pl-8"
                      placeholder="Buscar MCP o toolkit (github, slack, linear…)"
                      value={search}
                      onChange={(event) => {
                        setSearch(event.target.value)
                      }}
                    />
                  </div>
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(event) => {
                      event.preventDefault()
                      handleConnect(customToolkit)
                    }}
                  >
                    <Input
                      aria-label="Conectar otro toolkit por slug"
                      className="w-40"
                      disabled={!(overview?.configured ?? false)}
                      placeholder="Otro slug…"
                      value={customToolkit}
                      onChange={(event) => {
                        setCustomToolkit(event.target.value)
                      }}
                    />
                    <Button
                      disabled={!(overview?.configured ?? false) || customToolkit.trim() === "" || connectingToolkit !== null}
                      size="sm"
                      type="submit"
                      variant="outline"
                    >
                      Conectar
                    </Button>
                  </form>
                </div>

                {loading && overview === null ? (
                  <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted-foreground">
                    <LoaderIcon animate loop size={16} />
                    <span>Detectando MCPs configurados…</span>
                  </div>
                ) : filteredIntegrations.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-10 text-center text-muted-foreground">
                    <BlocksIcon size={24} />
                    <p className="text-[13px]">
                      {overview?.detectedMcps.length === 0
                        ? "No se encontraron integraciones que coincidan. Escribe un toolkit slug arriba para conectarlo con Composio."
                        : "Sin resultados para este filtro."}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {filteredIntegrations.map((integration) => (
                      <IntegrationRow
                        key={integration.toolkit}
                        configured={overview?.configured ?? false}
                        connecting={connectingToolkit === integration.toolkit}
                        integration={integration}
                        polling={pollingToolkit === integration.toolkit}
                        onConnect={handleConnect}
                        onCreateTask={openTaskCreatorFor}
                      />
                    ))}
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="tasks"
                animate={{ opacity: 1, x: 0 }}
                className="flex flex-col gap-3"
                exit={{ opacity: 0, x: 8 }}
                initial={{ opacity: 0, x: 8 }}
                transition={{ duration: 0.16 }}
              >
                <AnimatePresence>
                  {creatingTask ? (
                    <CreateTaskForm
                      botId={bot.id}
                      initialToolkit={taskDraftToolkit}
                      integrations={overview?.integrations ?? []}
                      place={place}
                      onCancel={() => {
                        setCreatingTask(false)
                      }}
                      onCreated={(created) => {
                        setTasks((previous) => [...previous, created])
                        setCreatingTask(false)
                      }}
                    />
                  ) : null}
                </AnimatePresence>

                {tasks.length === 0 && !creatingTask ? (
                  <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border py-10 text-center text-muted-foreground">
                    <SparklesIcon size={24} />
                    <div>
                      <p className="text-[13px] font-medium text-foreground">Sin tareas automatizadas</p>
                      <p className="mt-0.5 text-[12px]">
                        Crea una tarea para que {bot.spec.name} ejecute acciones MCP automáticamente sin pedirlo cada vez.
                      </p>
                    </div>
                    <Button
                      className={cn(!(overview?.configured ?? false) && "opacity-60")}
                      disabled={!(overview?.configured ?? false)}
                      size="sm"
                      type="button"
                      onClick={() => {
                        setTaskDraftToolkit("")
                        setCreatingTask(true)
                      }}
                    >
                      <PlusIcon size={13} />
                      Crear primera tarea
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {tasks.map((task) => (
                      <TaskRow
                        key={task.id}
                        busy={busyTaskIds.has(task.id)}
                        task={task}
                        onDelete={handleDeleteTask}
                        onRun={handleRunTask}
                        onToggle={handleToggleTask}
                      />
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <Separator />
        <div className="flex items-center justify-between px-5 py-2.5 text-[11px] text-muted-foreground">
          <span>
            {overview === null
              ? "Composio MCP"
              : `${String(overview.detectedMcps.length)} MCP(s) detectados · ${String(connectedCount)} conectados`}
          </span>
          <span>Los resultados de tareas se guardan en el chat del bot.</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}