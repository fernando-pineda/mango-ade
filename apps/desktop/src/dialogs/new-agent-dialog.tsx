import { useEffect, useRef, useState, type RefObject } from "react"
import { Badge, Button, Dialog, Input, Stack, Text, type BadgeProps } from "rift-ds"

import { newAgent, newBotWorker } from "@/actions"
import { PlaceSwitch } from "@/components/place-switch"
import { useFieldId } from "@/lib/field-id"
import { agentProviders, type AgentProvider, type PlaceId, type ProviderAuthStatus } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { ProgramIcon } from "@/sidebar/programs"
import { placesStore } from "@/state/places"

import { DirectoryField, usePlaceHome } from "./directory-field"
import "./dialogs.css"

const CUSTOM_PROVIDER = "__custom__"

export type AuthBadge = {
  label: string
  variant: NonNullable<BadgeProps["variant"]>
}

export function authBadge(status: ProviderAuthStatus): AuthBadge {
  switch (status) {
    case "signed_in":
      return { label: "Signed in", variant: "positive" }
    case "signed_out":
      return { label: "Sign in needed", variant: "warning" }
    case "unknown":
      return { label: "Installed", variant: "info" }
    case "not_installed":
      return { label: "Not installed", variant: "neutral" }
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
    <Stack data-slot="provider-picker" direction="column" gap="200">
      <Stack direction="row" gap="200" justify="between">
        <Text as="span" tier="paragraph-sm" tone="neutral">
          Provider
        </Text>
        {loading ? (
          <Text as="span" tier="caption" tone="neutral">
            Detecting…
          </Text>
        ) : null}
      </Stack>
      <div className="provider-picker-grid" data-dark-surface={darkSurface}>
        {providers.map((provider) => {
          const active = selectedId === provider.id
          const badge = authBadge(provider.authStatus)
          return (
            <Button
              key={provider.id}
              aria-label={`${provider.label}, ${badge.label}`}
              aria-pressed={active}
              className="provider-picker-button"
              data-auth-status={provider.authStatus}
              data-installed={provider.installed}
              data-provider-id={provider.id}
              iconLeft={<ProgramIcon program={provider.program} size={14} />}
              iconRight={<Badge label={badge.label} variant={badge.variant} />}
              label={provider.label}
              size="compact"
              title={
                provider.installed
                  ? (provider.binaryPath ?? provider.defaultCommand.join(" "))
                  : provider.installHint
                    ? `Install: ${provider.installHint}`
                    : "Not installed"
              }
              variant={active ? "primary" : "secondary"}
              onClick={() => {
                if (!provider.installed) {
                  setHintProvider(provider)
                  return
                }
                setHintProvider(null)
                onSelectProvider(provider)
              }}
            />
          )
        })}
        <Button
          aria-pressed={selectedId === CUSTOM_PROVIDER}
          className="provider-picker-button"
          data-provider-id="custom"
          iconLeft="terminal"
          label="Custom command"
          size="compact"
          variant={selectedId === CUSTOM_PROVIDER ? "primary" : "secondary"}
          onClick={() => {
            setHintProvider(null)
            onSelectCustom()
          }}
        />
      </div>
      {activeHint !== null ? (
        <Text role="status" tier="caption" tone="neutral">
          {activeHint}
        </Text>
      ) : null}
    </Stack>
  )
}

export type WorkerTarget = { place: PlaceId; bot: number }

function NewAgentForm({
  nameRef,
  onDone,
  onCancel,
  worker,
}: {
  nameRef: RefObject<HTMLInputElement | null>
  onDone: () => void
  onCancel: () => void
  worker?: WorkerTarget | null
}) {
  const fieldId = useFieldId()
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
  const { providers, loading } = useAgentProviders(place)
  const ready = place !== undefined && name.trim() !== "" && !busy

  const submit = async () => {
    if (place === undefined || !ready) return
    setBusy(true)
    setError(null)
    try {
      if (worker) {
        await newBotWorker(worker.place, worker.bot, name.trim(), cwd === "" ? null : cwd, line)
      } else {
        await newAgent(place, name.trim(), cwd === "" ? null : cwd, line)
      }
      onDone()
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <Stack
      as="form"
      direction="column"
      gap="400"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Input ref={nameRef} id={fieldId("name")} label="Name" name="name" placeholder="refactor-auth" value={name} onChange={(event) => { setName(event.target.value) }} />
      <Stack direction="column" gap="200">
        <Text as="span" tier="paragraph-sm" tone="neutral">
          Place
        </Text>
        {worker ? (
          <Text as="span" data-worker-place={worker.place}>
            {places.find((snapshot) => snapshot.place === worker.place)?.label ?? worker.place}
          </Text>
        ) : places.length === 0 ? (
          <Text as="span" tone="neutral">
            No place configured.
          </Text>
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
      </Stack>
      <Stack direction="column" gap="200">
        <Text as="span" tier="paragraph-sm" tone="neutral">
          Directory
        </Text>
        {place === undefined ? (
          <Input disabled aria-label="Directory" placeholder="Home directory" />
        ) : (
          <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
        )}
      </Stack>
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
        id={fieldId("command")}
        label="Command"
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
      {error !== null ? (
        <Text className="dialog-error" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
      ) : null}
      <Stack direction="row" gap="200" justify="end">
        <Button label="Cancel" variant="tertiary" onClick={onCancel} />
        <Button disabled={!ready} label={busy ? "Starting…" : "Start agent"} loading={busy} type="submit" />
      </Stack>
    </Stack>
  )
}

export function NewAgentDialog({
  open,
  onOpenChange,
  worker = null,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  worker?: WorkerTarget | null
}) {
  const nameRef = useRef<HTMLInputElement>(null)
  const close = () => {
    onOpenChange(false)
  }
  return (
    <Dialog initialFocus={nameRef} open={open} size="md" title={worker ? "New worker" : "New agent"} onOpenChange={onOpenChange}>
      {open ? (
        <NewAgentForm
          key={worker ? `${worker.place}:${String(worker.bot)}` : "new-agent"}
          nameRef={nameRef}
          worker={worker}
          onCancel={close}
          onDone={close}
        />
      ) : null}
    </Dialog>
  )
}
