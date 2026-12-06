import { useEffect, useState } from "react"

import { newAgent, newBotWorker } from "@/actions"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { PlaceSwitch } from "@/components/place-switch"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { agentProviders, type AgentProvider, type PlaceId, type ProviderAuthStatus } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { ProgramIcon } from "@/sidebar/programs"
import type { SessionKind } from "@/state/new-session"
import { placesStore } from "@/state/places"

import { DirectoryField, usePlaceHome } from "./directory-field"

const CUSTOM_PROVIDER = "__custom__"

export type AuthBadge = {
  label: string
  dotClass: string
  textClass: string
}

export function authBadge(status: ProviderAuthStatus): AuthBadge {
  switch (status) {
    case "signed_in":
      return {
        label: "Signed in",
        dotClass: "bg-emerald-500",
        textClass: "text-emerald-600 dark:text-emerald-400",
      }
    case "signed_out":
      return {
        label: "Sign in needed",
        dotClass: "bg-amber-500",
        textClass: "text-amber-600 dark:text-amber-400",
      }
    case "unknown":
      return {
        label: "Installed",
        dotClass: "bg-sky-500",
        textClass: "text-muted-foreground",
      }
    case "not_installed":
      return {
        label: "Not installed",
        dotClass: "bg-muted-foreground/40",
        textClass: "text-muted-foreground/70",
      }
  }
}

export function sortProviders(list: readonly AgentProvider[]): AgentProvider[] {
  const rank = (provider: AgentProvider): number => {
    if (!provider.installed) return 3
    if (provider.authStatus === "signed_in") return 0
    if (provider.authStatus === "unknown") return 1
    return 2
  }
  return [...list].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
}

export function useAgentProviders(place: PlaceId | undefined): {
  providers: readonly AgentProvider[]
  loading: boolean
} {
  const [loaded, setLoaded] = useState<{ place: PlaceId; providers: readonly AgentProvider[] } | null>(null)
  useEffect(() => {
    if (place === undefined) return
    let active = true
    agentProviders(place).then(
      (providers) => {
        if (active) setLoaded({ place, providers: sortProviders(providers) })
      },
      () => {
        if (active) setLoaded({ place, providers: [] })
      },
    )
    return () => {
      active = false
    }
  }, [place])
  if (place === undefined) return { providers: [], loading: false }
  if (loaded === null || loaded.place !== place) return { providers: [], loading: true }
  return { providers: loaded.providers, loading: false }
}

export function ProviderPicker({
  providers,
  loading,
  selectedId,
  onSelectProvider,
  onSelectCustom,
  darkSurface = false,
}: {
  providers: readonly AgentProvider[]
  loading: boolean
  selectedId: string
  onSelectProvider: (provider: AgentProvider) => void
  onSelectCustom: () => void
  darkSurface?: boolean
}) {
  const [hintProvider, setHintProvider] = useState<AgentProvider | null>(null)
  const selectedProvider = providers.find((item) => item.id === selectedId) ?? null
  const activeHint =
    selectedProvider && selectedProvider.authStatus === "signed_out" && selectedProvider.loginHint
      ? `Sign in with: ${selectedProvider.loginHint}`
      : hintProvider && !hintProvider.installed && hintProvider.installHint
        ? `${hintProvider.label} is not installed. Install with: ${hintProvider.installHint}`
        : null

  return (
    <div className="flex flex-col gap-1.5" data-slot="provider-picker">
      <div className="flex items-center justify-between">
        <span className={cn("text-[12px]", darkSurface ? "text-white/60" : "text-muted-foreground")}>Provider</span>
        {loading ? (
          <span className={cn("text-[11px]", darkSurface ? "text-white/40" : "text-muted-foreground/70")}>
            Detecting…
          </span>
        ) : null}
      </div>
      <div className={cn("grid grid-cols-1 gap-1.5 sm:grid-cols-2", darkSurface && "max-h-56 overflow-y-auto pr-0.5")}>
        {providers.map((provider) => {
          const active = selectedId === provider.id
          const badge = authBadge(provider.authStatus)
          return (
            <Button
              key={provider.id}
              aria-pressed={active}
              className={cn(
                "h-auto w-full justify-between gap-2 px-2.5 py-2 text-left text-[12px] font-normal",
                provider.installed ? "cursor-pointer" : "opacity-55",
                active
                  ? darkSurface
                    ? "border-white/40 bg-white/12 text-white hover:bg-white/15 hover:text-white"
                    : "border-foreground/30 bg-accent text-foreground hover:bg-accent"
                  : darkSurface
                    ? "border-white/10 bg-white/[0.03] text-white/85 hover:border-white/20 hover:bg-white/[0.06] hover:text-white"
                    : "border-border/70 bg-background hover:border-border hover:bg-accent/50",
              )}
              data-auth-status={provider.authStatus}
              data-provider-id={provider.id}
              title={
                provider.installed
                  ? (provider.binaryPath ?? provider.defaultCommand.join(" "))
                  : provider.installHint
                    ? `Install: ${provider.installHint}`
                    : "Not installed"
              }
              type="button"
              variant="outline"
              onClick={() => {
                if (!provider.installed) {
                  setHintProvider(provider)
                  return
                }
                setHintProvider(null)
                onSelectProvider(provider)
              }}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0">
                  <ProgramIcon program={provider.program} size={14} />
                </span>
                <span className="truncate font-medium">{provider.label}</span>
              </span>
              <span className={cn("flex shrink-0 items-center gap-1 text-[10px]", badge.textClass)}>
                <span className={cn("size-1.5 rounded-full", badge.dotClass)} />
                <span>{badge.label}</span>
              </span>
            </Button>
          )
        })}
        <Button
          aria-pressed={selectedId === CUSTOM_PROVIDER}
          className={cn(
            "h-auto w-full cursor-pointer justify-between gap-2 px-2.5 py-2 text-left text-[12px] font-normal",
            selectedId === CUSTOM_PROVIDER
              ? darkSurface
                ? "border-white/40 bg-white/12 text-white hover:bg-white/15 hover:text-white"
                : "border-foreground/30 bg-accent text-foreground hover:bg-accent"
              : darkSurface
                ? "border-white/10 bg-white/[0.03] text-white/85 hover:border-white/20 hover:bg-white/[0.06] hover:text-white"
                : "border-border/70 bg-background hover:border-border hover:bg-accent/50",
          )}
          data-provider-id="custom"
          type="button"
          variant="outline"
          onClick={() => {
            setHintProvider(null)
            onSelectCustom()
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">
              <TerminalIcon size={14} />
            </span>
            <span className="truncate font-medium">Custom command</span>
          </span>
        </Button>
      </div>
      {activeHint !== null ? (
        <p className={cn("text-[11px]", darkSurface ? "text-amber-300/90" : "text-muted-foreground")} role="status">
          {activeHint}
        </p>
      ) : null}
    </div>
  )
}

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

export type WorkerTarget = { place: PlaceId; bot: number }

export const TERMINAL_NAME = "terminal"

export function sessionTitle(kind: SessionKind, worker: boolean): string {
  if (worker) return "New worker"
  return kind === "terminal" ? "New terminal" : "New agent"
}

export function sessionRequest(kind: SessionKind, name: string, line: string): { name: string; line: string } | null {
  const trimmed = name.trim()
  if (kind === "terminal") return { name: trimmed === "" ? TERMINAL_NAME : trimmed, line: "" }
  return trimmed === "" ? null : { name: trimmed, line }
}

function NewAgentForm({ kind, onDone, worker }: { kind: SessionKind; onDone: () => void; worker?: WorkerTarget | null }) {
  const places = placesStore.use((state) => state.places)
  const [place, setPlace] = useState<PlaceId | undefined>(
    worker?.place ?? places.find(isConnected)?.place,
  )
  const [name, setName] = useState("")
  const [cwd, setCwd] = useState("")
  const [selectedProvider, setSelectedProvider] = useState<string>(CUSTOM_PROVIDER)
  const [line, setLine] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const home = usePlaceHome(place)
  const { providers, loading } = useAgentProviders(kind === "agent" ? place : undefined)
  const request = sessionRequest(kind, name, line)
  const ready = place !== undefined && request !== null && !busy

  const submit = async () => {
    if (place === undefined || request === null || !ready) return
    setBusy(true)
    setError(null)
    try {
      if (worker) {
        await newBotWorker(worker.place, worker.bot, request.name, cwd === "" ? null : cwd, request.line)
      } else {
        await newAgent(place, request.name, cwd === "" ? null : cwd, request.line)
      }
      onDone()
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldLabel label="Name">
        <Input autoFocus name="name" placeholder={kind === "terminal" ? TERMINAL_NAME : "refactor-auth"} value={name} onChange={(event) => { setName(event.target.value) }} />
      </FieldLabel>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] text-muted-foreground">Place</span>
        {worker ? (
          <span className="text-[13px]" data-worker-place={worker.place}>
            {places.find((snapshot) => snapshot.place === worker.place)?.label ?? worker.place}
          </span>
        ) : places.length === 0 ? (
          <span className="text-muted-foreground">No place configured.</span>
        ) : (
          <PlaceSwitch
            places={places}
            value={place}
            onValueChange={(next) => {
              setPlace(next)
              setCwd("")
              setSelectedProvider(CUSTOM_PROVIDER)
            }}
          />
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] text-muted-foreground">Directory</span>
        {place === undefined ? (
          <Input disabled placeholder="Home directory" />
        ) : (
          <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
        )}
      </div>
      {kind === "terminal" ? null : (
        <>
          <ProviderPicker
            loading={loading}
            providers={providers}
            selectedId={selectedProvider}
            onSelectCustom={() => {
              setSelectedProvider(CUSTOM_PROVIDER)
              setLine("")
            }}
            onSelectProvider={(provider) => {
              setSelectedProvider(provider.id)
              setLine(provider.defaultCommand.join(" "))
            }}
          />
          <FieldLabel label="Command">
            <Input
              name="command"
              placeholder="Login shell"
              value={line}
              onChange={(event) => {
                const next = event.target.value
                setLine(next)
                const matched = providers.find((item) => item.installed && item.defaultCommand.join(" ") === next.trim())
                setSelectedProvider(matched ? matched.id : CUSTOM_PROVIDER)
              }}
            />
          </FieldLabel>
        </>
      )}
      {error !== null ? <p className="text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Starting…" : kind === "terminal" ? "Start terminal" : "Start agent"}
        </Button>
      </div>
    </form>
  )
}

export function NewAgentDialog({
  open,
  kind = "agent",
  onOpenChange,
  worker = null,
}: {
  open: boolean
  kind?: SessionKind
  onOpenChange: (open: boolean) => void
  worker?: WorkerTarget | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[460px] p-5">
        <DialogTitle className="mb-4 text-[15px] font-medium">
          {sessionTitle(kind, worker !== null)}
        </DialogTitle>
        <NewAgentForm
          key={worker ? `${worker.place}:${String(worker.bot)}` : `new-${kind}`}
          kind={worker ? "agent" : kind}
          worker={worker}
          onDone={() => {
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}