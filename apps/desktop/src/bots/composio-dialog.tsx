import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { openUrl, type PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"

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

function ConnectionStatus({ state }: { state: ComposioConnectionState }) {
  switch (state) {
    case "connected":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Connected
        </span>
      )
    case "pending":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-amber-400">
          <LoaderIcon animate loop size={11} />
          Pending
        </span>
      )
    case "disconnected":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          Available
        </span>
      )
  }
}

export function localMcpKey(mcp: Pick<DiscoveredMcp, "name" | "path">): string {
  return `${mcp.path}:${mcp.name}`
}

function LocalMcpStatus({ mcp, toggling }: { mcp: DiscoveredMcp; toggling: boolean }) {
  if (toggling) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-amber-400">
        <LoaderIcon animate loop size={11} />
        {mcp.enabled ? "Turning off..." : "Starting..."}
      </span>
    )
  }
  if (!mcp.enabled) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
        Off
      </span>
    )
  }
  if (mcp.error !== null) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-destructive" title={mcp.error}>
        <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
        <span className="truncate">Failed: {mcp.error}</span>
      </span>
    )
  }
  const tools = mcp.tools ?? 0
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
      <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
      Ready · {tools} {tools === 1 ? "tool" : "tools"}
    </span>
  )
}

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
      <p className="text-[11px] text-muted-foreground">
        MCP servers found in config files on the machine that runs this bot. They run outside Composio: switch one on to
        let this bot list and call its tools. Mango starts it from its own config.
      </p>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="table-fixed" data-slot="local-mcps-table">
          <TableHeader>
            <TableRow className="bg-muted/30 hover:bg-muted/30">
              <TableHead className="w-[62%] sm:w-[34%]">Server</TableHead>
              <TableHead className="hidden sm:table-cell sm:w-[42%]">Source</TableHead>
              <TableHead className="w-[38%] text-right sm:w-[24%]">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {mcps.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell className="py-8 text-center text-xs whitespace-normal text-muted-foreground" colSpan={3}>
                  {emptyMessage}
                </TableCell>
              </TableRow>
            ) : (
              mcps.map((mcp) => (
                <TableRow key={localMcpKey(mcp)} data-local-mcp={mcp.name}>
                  <TableCell className="whitespace-normal">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">{mcp.name}</span>
                        <span className="shrink-0 rounded border border-border px-1 py-0 text-[10px] text-muted-foreground">
                          {mcp.transport}
                        </span>
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground" title={mcp.target}>
                        {mcp.target}
                      </span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground sm:hidden" title={mcp.path}>
                        {mcp.path}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal sm:table-cell">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-xs text-foreground">{mcp.source}</span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground" title={mcp.path}>
                        {mcp.path}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right whitespace-normal">
                    <div className="flex min-w-0 items-center justify-end gap-2">
                      <LocalMcpStatus mcp={mcp} toggling={togglingLocalMcp === localMcpKey(mcp)} />
                      <Switch
                        aria-label={`Enable ${mcp.name} for this bot`}
                        checked={mcp.enabled}
                        disabled={togglingLocalMcp !== null}
                        onCheckedChange={(checked) => {
                          onToggleLocalMcp(mcp, checked)
                        }}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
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
    <form
      className="flex flex-col gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2.5"
      data-slot="composio-vault-setup"
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-foreground">
            {configured ? "Update Composio API key" : "Composio API key"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            Stored in Mango Vault under <span className="font-mono text-foreground/80">{entryName}</span>. Supports{" "}
            <span className="font-mono">ck_...</span> and <span className="font-mono">ak_...</span> keys.
          </p>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 sm:w-72">
          <Input
            aria-label="Composio API key"
            autoComplete="off"
            className="h-8 text-xs"
            disabled={saving}
            placeholder="ak_... or ck_..."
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
            Save key
          </Button>
          {onCancel !== undefined ? (
            <Button className="shrink-0" size="sm" type="button" variant="ghost" onClick={onCancel}>
              Cancel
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

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-3 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <DialogTitle className="truncate text-sm font-semibold text-foreground">
            Connect MCPs
          </DialogTitle>
          <Badge className="font-normal" variant="secondary">
            {botName}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {overview?.configured ? (
            <Button
              size="xs"
              type="button"
              variant="ghost"
              onClick={onToggleKeyForm}
            >
              API key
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

      {overview !== null && (!overview.configured || showKeyForm || pollingToolkit !== null || bannerError !== null) ? (
        <div className="flex flex-col gap-2.5 border-b border-border px-3.5 py-2.5 sm:px-5 sm:py-3">
          {!overview.configured || showKeyForm ? (
            <InlineVaultKeyForm
              configured={overview.configured}
              entryName={overview.vaultEntry}
              onCancel={overview.configured ? onCancelKeyForm : undefined}
              onSave={onSaveKey}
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
                  Waiting for OAuth authorization for{" "}
                  <span className="font-mono text-foreground">{pollingToolkit}</span>
                </span>
              </span>
              <Button size="xs" type="button" variant="outline" onClick={onRefresh}>
                Check
              </Button>
            </div>
          ) : null}

          {bannerError !== null ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <span className="min-w-0 flex-1 break-words">{bannerError}</span>
              {overview.configured && !showKeyForm ? (
                <Button
                  className="shrink-0"
                  size="xs"
                  type="button"
                  variant="outline"
                  onClick={onShowKeyForm}
                >
                  Update API key
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : loadError !== null || actionError !== null ? (
        <div className="border-b border-border px-3.5 py-2.5 sm:px-5 sm:py-3">
          <p
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {actionError ?? loadError}
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 px-3.5 pt-2.5 pb-2 sm:px-5 sm:pt-3 sm:pb-2.5">
        <Input
          aria-label="Search MCPs"
          className="h-8 min-w-[180px] flex-1 text-xs"
          placeholder="Search MCPs..."
          value={search}
          onChange={(event) => {
            onSearchChange(event.target.value)
          }}
        />
        <div className="flex shrink-0 items-center gap-1 rounded-lg border border-border p-0.5">
          {filterOptions.map(([value, label]) => (
            <Button
              key={value}
              className={cn("h-6 px-2 text-xs", filter === value ? "bg-muted text-foreground" : "text-muted-foreground")}
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => {
                onFilterChange(value)
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-3 sm:px-5">
        {overview === null && loadError === null ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <LoaderIcon animate loop size={13} />
            Loading MCP catalog...
          </div>
        ) : filter === "local" ? (
          <LocalMcpsTable
            emptyMessage={mcpEmptyMessage({ search, filter, overview })}
            mcps={visibleLocalMcps}
            togglingLocalMcp={togglingLocalMcp}
            onToggleLocalMcp={onToggleLocalMcp}
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="table-fixed" data-slot="mcps-table">
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-[52%] sm:w-[46%]">Provider</TableHead>
                  <TableHead className="hidden sm:table-cell sm:w-[18%]">Status</TableHead>
                  <TableHead className="w-[48%] text-right sm:w-[36%]">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleIntegrations.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell className="py-8 text-center whitespace-normal" colSpan={3}>
                      <div className="flex flex-col items-center gap-2.5 text-xs text-muted-foreground">
                        <span>{mcpEmptyMessage({ search, filter, overview })}</span>
                        {trimmedSearchSlug !== "" && (overview?.configured ?? false) ? (
                          <Button
                            disabled={connectingToolkit === trimmedSearchSlug}
                            size="xs"
                            type="button"
                            variant="outline"
                            onClick={() => {
                              onConnect(trimmedSearchSlug)
                            }}
                          >
                            Connect &quot;{trimmedSearchSlug}&quot; with OAuth
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  visibleIntegrations.map((integration) => {
                    const isConnecting = connectingToolkit === integration.toolkit
                    const isDisconnecting = disconnectingToolkit === integration.toolkit
                    const isBusy = isConnecting || isDisconnecting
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
                              </div>
                              <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span className="truncate">{secondaryMeta}</span>
                                {integration.state !== "disconnected" ? (
                                  <span className="shrink-0 sm:hidden">
                                    · {integration.state === "connected" ? "Connected" : "Pending"}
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
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              disabled={!(overview?.configured ?? false) || isBusy}
                              size="xs"
                              type="button"
                              variant={integration.state === "pending" ? "secondary" : "outline"}
                              onClick={() => {
                                onConnect(integration.toolkit)
                              }}
                            >
                              {isConnecting ? <LoaderIcon animate loop size={11} /> : null}
                              {integration.state === "connected"
                                ? "Reconnect"
                                : integration.state === "pending"
                                  ? "Reopen"
                                  : "Connect"}
                            </Button>
                            {integration.state !== "disconnected" ? (
                              <Button
                                className="text-muted-foreground hover:text-destructive"
                                disabled={!(overview?.configured ?? false) || isBusy}
                                size="xs"
                                type="button"
                                variant="ghost"
                                onClick={() => {
                                  onDisconnect(integration.toolkit)
                                }}
                              >
                                {isDisconnecting ? <LoaderIcon animate loop size={11} /> : null}
                                Disconnect
                              </Button>
                            ) : null}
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

      {listLength > 0 ? (
        <div
          className="flex items-center justify-between gap-2 border-t border-border px-3.5 py-2.5 text-xs text-muted-foreground sm:px-5"
          data-slot="mcps-pagination"
        >
          <span className="tabular-nums">
            {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, listLength)} of {listLength}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              disabled={safePage <= 1}
              size="xs"
              type="button"
              variant="outline"
              onClick={() => {
                onPageChange(Math.max(1, safePage - 1))
              }}
            >
              Previous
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
                onPageChange(Math.min(totalPages, safePage + 1))
              }}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] w-[calc(100%-1.5rem)] max-w-3xl flex-col overflow-hidden p-0"
        data-composio-dialog=""
      >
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
      </DialogContent>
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