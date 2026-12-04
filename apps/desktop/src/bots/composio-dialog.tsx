import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import {
  Alert,
  Button,
  Chip,
  Dialog,
  EmptyState,
  Input,
  Pagination,
  Panel,
  SegmentedControl,
  Spinner,
  StatusDot,
  Table,
  Text,
  ToggleSwitch,
} from "rift-ds"

import { openUrl, type PlaceId } from "@/lib/ipc"

import {
  botComposioConnect,
  botComposioDisconnect,
  botComposioStatus,
  botLocalMcpSet,
  saveComposioVaultKey,
  sortIntegrations,
  type ComposioConnectionState,
  type ComposioOverview,
  type DiscoveredMcp,
} from "./composio-tasks"
import type { Bot } from "./ipc"
import { ProviderIcon } from "./provider-icon"

const OAUTH_POLL_INTERVAL_MS = 3000
const PAGE_SIZE = 12

type McpFilter = "all" | "connected" | "local"

const MCP_COLUMNS = [
  { key: "provider", header: "Provider", width: "46%", rowHeader: true },
  { key: "status", header: "Status", width: "18%" },
  { key: "action", header: "Action", width: "36%", align: "end" as const },
]

type StateVariant = "positive" | "warning" | "error" | "neutral"

export function StateLabel({ variant, busy = false, title, children }: { variant: StateVariant; busy?: boolean; title?: string; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={title}>
      {busy ? <Spinner size="sm" tone="inherit" /> : <StatusDot decorative size="xs" variant={variant} />}
      <Text as="span" tier="caption" tone={variant === "positive" ? "default" : variant} truncate>
        {children}
      </Text>
    </span>
  )
}

export function LoadingRow({ children }: { children: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12">
      <Spinner size="sm" tone="neutral" />
      <Text tier="caption" tone="neutral">
        {children}
      </Text>
    </div>
  )
}

function ConnectionStatus({ state }: { state: ComposioConnectionState }) {
  switch (state) {
    case "connected":
      return <StateLabel variant="positive">Connected</StateLabel>
    case "pending":
      return (
        <StateLabel busy variant="warning">
          Pending
        </StateLabel>
      )
    case "disconnected":
      return <StateLabel variant="neutral">Available</StateLabel>
  }
}

export function localMcpKey(mcp: Pick<DiscoveredMcp, "name" | "path">): string {
  return `${mcp.path}:${mcp.name}`
}

function LocalMcpStatus({ mcp, toggling }: { mcp: DiscoveredMcp; toggling: boolean }) {
  if (toggling) {
    return (
      <StateLabel busy variant="warning">
        {mcp.enabled ? "Turning off..." : "Starting..."}
      </StateLabel>
    )
  }
  if (!mcp.enabled) return <StateLabel variant="neutral">Off</StateLabel>
  if (mcp.error !== null) {
    return (
      <StateLabel title={mcp.error} variant="error">
        Failed: {mcp.error}
      </StateLabel>
    )
  }
  const tools = mcp.tools ?? 0
  return (
    <StateLabel variant="positive">
      Ready · {tools} {tools === 1 ? "tool" : "tools"}
    </StateLabel>
  )
}

function MonoCaption({ children }: { children: string }) {
  return (
    <Text className="block" tier="code" title={children} truncate as="span">
      {children}
    </Text>
  )
}

const LOCAL_MCP_COLUMNS = [
  { key: "server", header: "Server", width: "34%", rowHeader: true },
  { key: "source", header: "Source", width: "42%" },
  { key: "status", header: "Status", width: "24%", align: "end" as const },
]

function LocalMcpsTable({
  mcps,
  emptyMessage,
  togglingLocalMcp,
  onToggleLocalMcp,
}: {
  mcps: readonly DiscoveredMcp[]
  emptyMessage: string
  togglingLocalMcp: string | null
  onToggleLocalMcp: (mcp: DiscoveredMcp, enabled: boolean) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <Text tier="caption" tone="neutral">
        MCP servers found in config files on the machine that runs this bot. They run outside Composio: switch one on to
        let this bot list and call its tools. Mango starts it from its own config.
      </Text>
      {mcps.length === 0 ? (
        <EmptyState icon="dns" size="compact" title={emptyMessage} variant="bordered" />
      ) : (
        <Table
          bordered
          className="table-fixed"
          columns={LOCAL_MCP_COLUMNS}
          data-slot="local-mcps-table"
          rows={mcps.map((mcp) => ({
            id: localMcpKey(mcp),
            cells: {
              server: (
                <div className="flex min-w-0 flex-col gap-0.5" data-local-mcp={mcp.name}>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Text as="span" tier="paragraph-sm" truncate weight="emphasis">
                      {mcp.name}
                    </Text>
                    <Chip label={mcp.transport} size="compact" />
                  </div>
                  <MonoCaption>{mcp.target}</MonoCaption>
                </div>
              ),
              source: (
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Text as="span" tier="paragraph-sm" truncate>
                    {mcp.source}
                  </Text>
                  <MonoCaption>{mcp.path}</MonoCaption>
                </div>
              ),
              status: (
                <div className="flex min-w-0 items-center justify-end gap-2">
                  <LocalMcpStatus mcp={mcp} toggling={togglingLocalMcp === localMcpKey(mcp)} />
                  <ToggleSwitch
                    checked={mcp.enabled}
                    disabled={togglingLocalMcp !== null}
                    label={`Enable ${mcp.name} for this bot`}
                    showLabel={false}
                    size="compact"
                    onCheckedChange={(checked) => {
                      onToggleLocalMcp(mcp, checked)
                    }}
                  />
                </div>
              ),
            },
          }))}
          size="compact"
        />
      )}
    </div>
  )
}

export function mcpEmptyMessage({
  search,
  filter,
  overview,
}: {
  search: string
  filter: McpFilter
  overview: ComposioOverview | null
}): string {
  if (search.trim() !== "") return `No results for "${search.trim()}".`
  if (filter === "local") return "No local MCP servers found in the known config files."
  if (filter === "connected") return "No MCPs connected to this bot yet."
  if (overview?.configured) {
    if (overview.error !== null) return "Could not load MCP catalog with the current API key."
    return "No MCPs available."
  }
  return "Add your Composio API key to load the MCP catalog."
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
      setError("Enter your Composio API key.")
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
    <Panel bordered padding="compact">
      <form className="flex flex-col gap-2" data-slot="composio-vault-setup" onSubmit={handleSubmit}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <Text tier="paragraph-sm" weight="emphasis">
              {configured ? "Update Composio API key" : "Composio API key"}
            </Text>
            <Text tier="caption" tone="neutral">
              Stored in Mango Vault under <Text as="span" tier="code">{entryName}</Text>. Supports{" "}
              <Text as="span" tier="code">ck_...</Text> and <Text as="span" tier="code">ak_...</Text> keys.
            </Text>
          </div>

          <div className="flex min-w-0 items-center gap-1.5 sm:w-72">
            <Input
              aria-label="Composio API key"
              autoComplete="off"
              className="min-w-0 flex-1"
              disabled={saving}
              placeholder="ak_... or ck_..."
              size="compact"
              type="password"
              value={apiKey}
              onValueChange={setApiKey}
            />
            <Button disabled={apiKey.trim() === ""} label="Save key" loading={saving} size="compact" type="submit" />
            {onCancel !== undefined ? <Button label="Cancel" size="compact" tone="neutral" variant="tertiary" onClick={onCancel} /> : null}
          </div>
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

export function ComposioDialogBody({
  botName,
  overview,
  loading,
  loadError,
  actionError,
  search,
  filter,
  page,
  showKeyForm,
  connectingToolkit,
  disconnectingToolkit,
  togglingLocalMcp,
  pollingToolkit,
  onSearchChange,
  onFilterChange,
  onPageChange,
  onToggleKeyForm,
  onShowKeyForm,
  onCancelKeyForm,
  onSaveKey,
  onRefresh,
  onConnect,
  onDisconnect,
  onToggleLocalMcp,
}: {
  botName: string
  overview: ComposioOverview | null
  loading: boolean
  loadError: string | null
  actionError: string | null
  search: string
  filter: McpFilter
  page: number
  showKeyForm: boolean
  connectingToolkit: string | null
  disconnectingToolkit: string | null
  togglingLocalMcp: string | null
  pollingToolkit: string | null
  onSearchChange: (value: string) => void
  onFilterChange: (value: McpFilter) => void
  onPageChange: (page: number) => void
  onToggleKeyForm: () => void
  onShowKeyForm: () => void
  onCancelKeyForm: () => void
  onSaveKey: (apiKey: string) => Promise<void>
  onRefresh: () => void
  onConnect: (toolkit: string) => void
  onDisconnect: (toolkit: string) => void
  onToggleLocalMcp: (mcp: DiscoveredMcp, enabled: boolean) => void
}) {
  const sortedIntegrations = useMemo(
    () => sortIntegrations(overview?.integrations ?? []),
    [overview],
  )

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
        (item.category?.toLowerCase().includes(query) ?? false),
    )
  }, [sortedIntegrations, filter, search])

  const localMcps = useMemo(() => overview?.detectedMcps ?? [], [overview])

  const filteredLocalMcps = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (query === "") return localMcps
    return localMcps.filter((mcp) =>
      [mcp.name, mcp.source, mcp.path, mcp.target].some((field) => field.toLowerCase().includes(query)),
    )
  }, [localMcps, search])

  const filterOptions: readonly (readonly [McpFilter, string])[] = [
    ["all", `All (${String(sortedIntegrations.length)})`],
    ["connected", `Connected (${String(connectedCount)})`],
    ["local", `Local (${String(localMcps.length)})`],
  ]

  const listLength = filter === "local" ? filteredLocalMcps.length : filteredIntegrations.length
  const totalPages = Math.max(1, Math.ceil(listLength / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageStart = (safePage - 1) * PAGE_SIZE
  const visibleIntegrations = useMemo(
    () => filteredIntegrations.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredIntegrations, pageStart],
  )
  const visibleLocalMcps = useMemo(
    () => filteredLocalMcps.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredLocalMcps, pageStart],
  )

  const trimmedSearchSlug = search
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")

  const bannerError = actionError ?? loadError ?? overview?.error ?? null
  const configured = overview?.configured ?? false

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <Chip label={botName} size="compact" />
        <div className="flex shrink-0 items-center gap-1">
          {configured ? <Button label="API key" size="compact" tone="neutral" variant="tertiary" onClick={onToggleKeyForm} /> : null}
          <Button label="Refresh" loading={loading} size="compact" tone="neutral" variant="tertiary" onClick={onRefresh} />
        </div>
      </div>

      {overview !== null && (!overview.configured || showKeyForm || pollingToolkit !== null || bannerError !== null) ? (
        <div className="flex flex-col gap-2.5">
          {!overview.configured || showKeyForm ? (
            <InlineVaultKeyForm
              configured={overview.configured}
              entryName={overview.vaultEntry}
              onCancel={overview.configured ? onCancelKeyForm : undefined}
              onSave={onSaveKey}
            />
          ) : null}

          {pollingToolkit !== null ? (
            <Alert
              action={<Button label="Check" size="compact" variant="secondary" onClick={onRefresh} />}
              data-slot="oauth-polling"
              description={
                <>
                  Waiting for OAuth authorization for <Text as="span" tier="code">{pollingToolkit}</Text>
                </>
              }
              icon={<Spinner size="sm" tone="inherit" />}
              role="status"
              size="compact"
              variant="info"
            />
          ) : null}

          {bannerError !== null ? (
            <Alert
              action={
                overview.configured && !showKeyForm ? (
                  <Button label="Update API key" size="compact" variant="secondary" onClick={onShowKeyForm} />
                ) : undefined
              }
              className="break-words"
              description={bannerError}
              size="compact"
              variant="error"
            />
          ) : null}
        </div>
      ) : loadError !== null || actionError !== null ? (
        <Alert className="break-words" description={actionError ?? loadError} size="compact" variant="error" />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search MCPs"
          className="min-w-[180px] flex-1"
          iconLeft="search"
          placeholder="Search MCPs..."
          size="compact"
          type="search"
          value={search}
          onValueChange={onSearchChange}
        />
        <SegmentedControl
          aria-label="Filter MCPs"
          segments={filterOptions.map(([value, label]) => ({ value, label }))}
          size="compact"
          tone="neutral"
          value={filter}
          onValueChange={(value) => {
            onFilterChange(value as McpFilter)
          }}
        />
      </div>

      {overview === null && loadError === null ? (
        <LoadingRow>Loading MCP catalog...</LoadingRow>
      ) : filter === "local" ? (
        <LocalMcpsTable
          emptyMessage={mcpEmptyMessage({ search, filter, overview })}
          mcps={visibleLocalMcps}
          togglingLocalMcp={togglingLocalMcp}
          onToggleLocalMcp={onToggleLocalMcp}
        />
      ) : visibleIntegrations.length === 0 ? (
        <EmptyState
          action={
            trimmedSearchSlug !== "" && configured ? (
              <Button
                disabled={connectingToolkit === trimmedSearchSlug}
                label={`Connect "${trimmedSearchSlug}" with OAuth`}
                size="compact"
                variant="secondary"
                onClick={() => {
                  onConnect(trimmedSearchSlug)
                }}
              />
            ) : undefined
          }
          icon="extension"
          size="compact"
          title={mcpEmptyMessage({ search, filter, overview })}
          variant="bordered"
        />
      ) : (
        <Table
          bordered
          className="table-fixed"
          columns={MCP_COLUMNS}
          data-slot="mcps-table"
          rows={visibleIntegrations.map((integration) => {
            const isConnecting = connectingToolkit === integration.toolkit
            const isDisconnecting = disconnectingToolkit === integration.toolkit
            const isBusy = isConnecting || isDisconnecting
            return {
              id: integration.toolkit,
              selected: integration.state === "connected",
              cells: {
                provider: (
                  <div className="flex min-w-0 items-center gap-2.5" data-toolkit={integration.toolkit}>
                    <ProviderIcon label={integration.label} logo={integration.logo} size={22} toolkit={integration.toolkit} />
                    <div className="min-w-0 flex-1">
                      <Text tier="paragraph-sm" truncate weight="emphasis">
                        {integration.label}
                      </Text>
                      <Text tier="caption" tone="neutral" truncate>
                        {integration.category ?? integration.toolkit}
                      </Text>
                    </div>
                  </div>
                ),
                status: <ConnectionStatus state={integration.state} />,
                action: (
                  <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                    <Button
                      disabled={!configured || isBusy}
                      label={integration.state === "connected" ? "Reconnect" : integration.state === "pending" ? "Reopen" : "Connect"}
                      loading={isConnecting}
                      size="compact"
                      tone={integration.state === "pending" ? "neutral" : "default"}
                      variant="secondary"
                      onClick={() => {
                        onConnect(integration.toolkit)
                      }}
                    />
                    {integration.state !== "disconnected" ? (
                      <Button
                        disabled={!configured || isBusy}
                        label="Disconnect"
                        loading={isDisconnecting}
                        size="compact"
                        tone="destructive"
                        variant="tertiary"
                        onClick={() => {
                          onDisconnect(integration.toolkit)
                        }}
                      />
                    ) : null}
                  </div>
                ),
              },
            }
          })}
          size="compact"
        />
      )}

      {listLength > 0 ? (
        <div className="flex items-center justify-between gap-2" data-slot="mcps-pagination">
          <Text numeric tier="caption" tone="neutral">
            {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, listLength)} of {listLength}
          </Text>
          <Pagination aria-label="MCP pages" page={safePage} pageCount={totalPages} size="compact" onPageChange={onPageChange} />
        </div>
      ) : null}
    </div>
  )
}

function ComposioDialogScoped({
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
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState<McpFilter>("all")
  const [page, setPage] = useState(1)
  const [showKeyForm, setShowKeyForm] = useState(false)
  const [connectingToolkit, setConnectingToolkit] = useState<string | null>(null)
  const [disconnectingToolkit, setDisconnectingToolkit] = useState<string | null>(null)
  const [togglingLocalMcp, setTogglingLocalMcp] = useState<string | null>(null)
  const [pollingTarget, setPollingTarget] = useState<{
    toolkit: string
    previousAccountId: string | null
  } | null>(null)
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const applyLoaded = useCallback((nextOverview: ComposioOverview) => {
    setOverview(nextOverview)
    setLoadError(null)
    setPollingTarget((current) => {
      if (current === null) return null
      const matched = nextOverview.integrations.find((item) => item.toolkit === current.toolkit)
      if (matched?.state !== "connected") return current
      if (current.previousAccountId !== null && matched.connectedAccountId === current.previousAccountId) {
        return current
      }
      return null
    })
  }, [])

  const refresh = useCallback(async () => {
    const requestSeq = ++requestSeqRef.current
    setLoading(true)
    setLoadError(null)
    setActionError(null)
    try {
      const nextOverview = await botComposioStatus(place, bot.id)
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return
      applyLoaded(nextOverview)
    } catch (failure) {
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return
      setLoadError(String(failure))
    } finally {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
        setLoading(false)
      }
    }
  }, [place, bot.id, applyLoaded])

  useEffect(() => {
    if (!open) return
    const requestSeq = ++requestSeqRef.current
    botComposioStatus(place, bot.id).then(
      (nextOverview) => {
        if (mountedRef.current && requestSeqRef.current === requestSeq) {
          applyLoaded(nextOverview)
        }
      },
      (failure: unknown) => {
        if (mountedRef.current && requestSeqRef.current === requestSeq) {
          setLoadError(String(failure))
        }
      },
    )
  }, [open, place, bot.id, applyLoaded])

  useEffect(() => {
    if (!open || pollingTarget === null) return
    let timer: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
    const start = () => {
      if (timer !== null || document.visibilityState === "hidden") return
      timer = setInterval(() => {
        void refresh()
      }, OAUTH_POLL_INTERVAL_MS)
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stop()
      } else {
        void refresh()
        start()
      }
    }
    start()
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [open, pollingTarget, refresh])

  const handleSaveKey = async (apiKey: string) => {
    const entryName = overview?.vaultEntry ?? "composio"
    await saveComposioVaultKey(place, entryName, apiKey)
    if (!mountedRef.current) return
    setShowKeyForm(false)
    setActionError(null)
    await refresh()
  }

  const handleConnect = (toolkit: string) => {
    const slug = toolkit.trim().toLowerCase()
    if (slug === "") return
    const existing = overview?.integrations.find((item) => item.toolkit === slug)
    const previousAccountId = existing?.state === "connected" ? existing.connectedAccountId : null
    setConnectingToolkit(slug)
    setActionError(null)
    botComposioConnect(place, bot.id, slug)
      .then((link) => openUrl(link.redirectUrl).then(() => link))
      .then(
        (link) => {
          if (!mountedRef.current) return
          setConnectingToolkit(null)
          setPollingTarget({ toolkit: link.toolkit, previousAccountId })
          void refresh()
        },
        (failure: unknown) => {
          if (!mountedRef.current) return
          setConnectingToolkit(null)
          setActionError(`Failed to start OAuth for ${slug}: ${String(failure)}`)
        },
      )
  }

  const handleDisconnect = (toolkit: string) => {
    const slug = toolkit.trim().toLowerCase()
    if (slug === "") return
    setDisconnectingToolkit(slug)
    setActionError(null)
    botComposioDisconnect(place, bot.id, slug).then(
      () => {
        if (!mountedRef.current) return
        setDisconnectingToolkit(null)
        setPollingTarget((current) => (current?.toolkit === slug ? null : current))
        void refresh()
      },
      (failure: unknown) => {
        if (!mountedRef.current) return
        setDisconnectingToolkit(null)
        setActionError(`Failed to disconnect ${slug}: ${String(failure)}`)
      },
    )
  }

  const handleToggleLocalMcp = (mcp: DiscoveredMcp, enabled: boolean) => {
    const requestSeq = ++requestSeqRef.current
    setTogglingLocalMcp(localMcpKey(mcp))
    setActionError(null)
    botLocalMcpSet(place, bot.id, mcp, enabled).then(
      (nextOverview) => {
        if (!mountedRef.current) return
        setTogglingLocalMcp(null)
        if (requestSeqRef.current === requestSeq) applyLoaded(nextOverview)
      },
      (failure: unknown) => {
        if (!mountedRef.current) return
        setTogglingLocalMcp(null)
        setActionError(`Failed to ${enabled ? "enable" : "disable"} ${mcp.name}: ${String(failure)}`)
      },
    )
  }

  return (
    <Dialog data-composio-dialog="" open={open} size="lg" title="Connect MCPs" onOpenChange={onOpenChange}>
      <ComposioDialogBody
        actionError={actionError}
        botName={bot.spec.name}
        connectingToolkit={connectingToolkit}
        disconnectingToolkit={disconnectingToolkit}
        togglingLocalMcp={togglingLocalMcp}
        filter={filter}
        loadError={loadError}
        loading={loading}
        overview={overview}
        page={page}
        pollingToolkit={pollingTarget?.toolkit ?? null}
        search={search}
        showKeyForm={showKeyForm}
        onCancelKeyForm={() => {
          setShowKeyForm(false)
        }}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
        onToggleLocalMcp={handleToggleLocalMcp}
        onFilterChange={(nextFilter) => {
          setFilter(nextFilter)
          setPage(1)
        }}
        onPageChange={setPage}
        onRefresh={() => {
          void refresh()
        }}
        onSaveKey={handleSaveKey}
        onSearchChange={(value) => {
          setSearch(value)
          setPage(1)
        }}
        onShowKeyForm={() => {
          setShowKeyForm(true)
        }}
        onToggleKeyForm={() => {
          setShowKeyForm((current) => !current)
        }}
      />
    </Dialog>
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
  return (
    <ComposioDialogScoped
      key={`${place}:${String(bot.id)}`}
      bot={bot}
      open={open}
      place={place}
      onOpenChange={onOpenChange}
    />
  )
}