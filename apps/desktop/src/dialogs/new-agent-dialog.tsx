import { RiTerminalBoxLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { newAgent, newBotWorker } from "@/actions"
import { PlaceSwitch } from "@/components/place-switch"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { agentProviders, type AgentProvider, type PlaceId, type ProviderAuthStatus } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cx } from "@/utils/cx"
import { ProgramIcon } from "@/sidebar/programs"
import type { SessionKind } from "@/state/new-session"
import { placesStore } from "@/state/places"

import { DirectoryField, usePlaceHome } from "./directory-field"

const CUSTOM_PROVIDER = "__custom__"

const TILE =
  "flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-start text-body-2-regular outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring"
const TILE_ACTIVE = "border-foreground-icon-secondary bg-background-tertiary-default text-text-primary hover:bg-background-tertiary-default"
const TILE_IDLE = "border-separator-border bg-background-full text-text-primary hover:bg-background-secondary-hover"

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
        dotClass: "bg-lime-500",
        textClass: "text-state-success-text",
      }
    case "signed_out":
      return {
        label: "Sign in needed",
        dotClass: "bg-yellow-500",
        textClass: "text-status-yellow-text",
      }
    case "unknown":
      return {
        label: "Installed",
        dotClass: "bg-blue-500",
        textClass: "text-text-secondary",
      }
    case "not_installed":
      return {
        label: "Not installed",
        dotClass: "bg-foreground-icon-tertiary/40",
        textClass: "text-text-tertiary",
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
}: {
  providers: readonly AgentProvider[]
  loading: boolean
  selectedId: string
  onSelectProvider: (provider: AgentProvider) => void
  onSelectCustom: () => void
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
        <span className="text-body-medium text-text-primary">Provider</span>
        {loading ? <span className="text-caption-1-regular text-text-tertiary">Detecting…</span> : null}
      </div>
      <div className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
        {providers.map((provider) => {
          const active = selectedId === provider.id
          const badge = authBadge(provider.authStatus)
          return (
            <button
              key={provider.id}
              aria-pressed={active}
              className={cx(TILE, provider.installed ? "cursor-pointer" : "opacity-55", active ? TILE_ACTIVE : TILE_IDLE)}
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
                <span className="truncate">{provider.label}</span>
              </span>
              <span className={cx("flex shrink-0 items-center gap-1 text-caption-2-medium", badge.textClass)}>
                <span className={cx("size-1.5 rounded-full", badge.dotClass)} />
                <span>{badge.label}</span>
              </span>
            </button>
          )
        })}
        <button
          aria-pressed={selectedId === CUSTOM_PROVIDER}
          className={cx(TILE, "cursor-pointer", selectedId === CUSTOM_PROVIDER ? TILE_ACTIVE : TILE_IDLE)}
          data-provider-id="custom"
          type="button"
          onClick={() => {
            setHintProvider(null)
            onSelectCustom()
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">
              <RiTerminalBoxLine size={14} />
            </span>
            <span className="truncate">Custom command</span>
          </span>
        </button>
      </div>
      {activeHint !== null ? (
        <p className="text-caption-1-regular text-text-secondary" role="status">
          {activeHint}
        </p>
      ) : null}
    </div>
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
  const close = useModalClose()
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
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <ModalBody className="flex flex-col gap-4">
        <Input autoFocus label="Name" name="name" placeholder={kind === "terminal" ? TERMINAL_NAME : "refactor-auth"} value={name} onChange={setName} />
        <div className="flex flex-col gap-1.5">
          <span className="text-body-medium text-text-primary">Place</span>
          {worker ? (
            <span className="text-body-regular text-text-primary" data-worker-place={worker.place}>
              {places.find((snapshot) => snapshot.place === worker.place)?.label ?? worker.place}
            </span>
          ) : places.length === 0 ? (
            <span className="text-text-secondary">No place configured.</span>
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
          <span className="text-body-medium text-text-primary">Directory</span>
          {place === undefined ? (
            <Input aria-label="Directory" isDisabled placeholder="Home directory" />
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
            <Input
              label="Command"
              name="command"
              placeholder="Login shell"
              value={line}
              onChange={(next) => {
                setLine(next)
                const matched = providers.find((item) => item.installed && item.defaultCommand.join(" ") === next.trim())
                setSelectedProvider(matched ? matched.id : CUSTOM_PROVIDER)
              }}
            />
          </>
        )}
        {error !== null ? (
          <p className="text-text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? "Starting…" : kind === "terminal" ? "Start terminal" : "Start agent"}
        </Button>
      </ModalFooter>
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
    <Modal isOpen={open} size="md" onOpenChange={onOpenChange}>
      <ModalHeader title={sessionTitle(kind, worker !== null)} />
      <NewAgentForm
        key={worker ? `${worker.place}:${String(worker.bot)}` : `new-${kind}`}
        kind={worker ? "agent" : kind}
        worker={worker}
        onDone={() => {
          onOpenChange(false)
        }}
      />
    </Modal>
  )
}