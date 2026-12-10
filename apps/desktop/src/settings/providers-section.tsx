import { RiAlertLine, RiCheckLine, RiFileCopyLine, RiRefreshLine, RiRobot2Line, RiTerminalBoxLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { newTerminal } from "@/actions"
import type { Provider } from "@/bots/ipc"
import { botsStore, checkProviders, loadProviders, setProviderEnabled } from "@/bots/store"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Switch } from "@/components/base/switch/switch"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cx } from "@/utils/cx"
import { placesStore } from "@/state/places"
import { vaultRequestStore, viewStore } from "@/state/view"

import { ComposableUiSetting } from "./composable-ui-setting"
import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

type Line = { text: string; tone: "muted" | "error" }

function firstLine(text: string): string {
  return text.split("\n")[0] ?? ""
}

function CommandLine({ place, name, command }: { place: PlaceId; name: string; command: string }) {
  return (
    <span className="flex items-center gap-1" data-provider-command="">
      <code className="min-w-0 flex-1 truncate rounded bg-background-tertiary-default px-1.5 py-0.5 font-mono text-[11px] text-text-primary" title={command}>
        {command}
      </code>
      <button
        aria-label="Copy the command"
        className="rounded p-1 text-text-secondary transition-colors hover:bg-background-tertiary-default hover:text-text-primary"
        title="Copy"
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(command)
        }}
      >
        <RiFileCopyLine size={12} />
      </button>
      <button
        aria-label="Run the command in a new terminal"
        className="rounded p-1 text-text-secondary transition-colors hover:bg-background-tertiary-default hover:text-text-primary"
        title="Run in a new terminal"
        type="button"
        onClick={() => {
          void newTerminal(place, name, null, command)
        }}
      >
        <RiTerminalBoxLine size={12} />
      </button>
    </span>
  )
}

function statusLine(provider: Provider, placeLabel: string): Line {
  const { status } = provider
  switch (status.state) {
    case "ready":
      return { text: `Ready on ${placeLabel}`, tone: "muted" }
    case "turned-off":
      return { text: `Turned off on ${placeLabel} · Turn on to check and use`, tone: "muted" }
    case "not-found":
      return { text: `${status.command} is not installed on ${placeLabel}`, tone: "muted" }
    case "needs-vault-entry":
      return { text: `add the vault entry ${status.entry} on ${placeLabel}`, tone: "muted" }
    case "vault-unreadable":
      return { text: `Failed: ${firstLine(status.error)}`, tone: "error" }
    case "needs-login":
      return { text: `Needs a login on ${placeLabel}`, tone: "muted" }
    case "cannot-start":
      return { text: `Cannot start on ${placeLabel}: ${firstLine(status.error)}`, tone: "error" }
  }
}

function Extra({ place, provider }: { place: PlaceId; provider: Provider }) {
  const { status } = provider
  if (status.state === "not-found") {
    return status.install === null ? (
      <span>Install it, then check again.</span>
    ) : (
      <>
        <span>Install it with this command, then check again:</span>
        <CommandLine command={status.install} name={`install ${provider.label}`} place={place} />
      </>
    )
  }
  if (status.state === "needs-login") {
    return (
      <>
        <span>Sign in with one of these commands, then check again:</span>
        {status.logins.map((login) => (
          <span key={login.name} className="flex flex-col gap-0.5" data-provider-login={login.name}>
            <span>{login.description}</span>
            <CommandLine command={login.command.join(" ")} name={`${provider.label} login`} place={place} />
          </span>
        ))}
      </>
    )
  }
  return <span>Keeps its own shell and file tools.</span>
}

function statusIcon(status: Provider["status"]) {
  if (status.state === "ready") return <RiCheckLine size={16} />
  if (status.state === "turned-off") return <RiRobot2Line size={16} />
  return <RiAlertLine size={16} />
}

function ProviderRow({
  snapshot,
  provider,
  onConfirm,
  onFailure,
}: {
  snapshot: PlaceSnapshot
  provider: Provider
  onConfirm: (confirmation: Confirmation) => void
  onFailure: (failure: string | null) => void
}) {
  const place = snapshot.place
  const line = statusLine(provider, snapshot.label)
  const { status } = provider
  const turnOn = (enabled: boolean) => {
    onFailure(null)
    return setProviderEnabled(place, provider.id, enabled).catch((failure: unknown) => {
      onFailure(`Could not turn ${provider.label} ${enabled ? "on" : "off"}: ${String(failure)}`)
    })
  }
  return (
    <SettingsRow
      data-provider={provider.id}
      data-provider-state={status.state}
      detail={
        <span className="flex flex-col gap-0.5">
          <span className={cx(line.tone === "error" ? "text-text-destructive" : "text-text-secondary")}>{line.text}</span>
          <Extra place={place} provider={provider} />
        </span>
      }
      icon={statusIcon(status)}
      title={provider.label}
    >
      <span className="flex items-center gap-3">
        {status.state === "needs-vault-entry" ? (
          <Button
            data-provider-vault={status.entry}
            variant="secondary"
            size="small"
            onClick={() => {
              vaultRequestStore.set({ place, name: status.entry })
              viewStore.set("vault")
            }}
          >
            Open Vault
          </Button>
        ) : null}
        <Switch
          aria-label={`Turn on ${provider.label}`}
          isSelected={status.state !== "turned-off"}
          onChange={(checked) => {
            if (checked) {
              onConfirm({
                title: `Turn on ${provider.label}?`,
                detail: "It keeps its own shell and file tools, so an agent that uses it can run any command and read any file as you.",
                action: "Turn on",
                run: () => turnOn(true),
              })
              return
            }
            void turnOn(checked)
          }}
        />
      </span>
    </SettingsRow>
  )
}

function PlaceProviders({ snapshot, onConfirm }: { snapshot: PlaceSnapshot; onConfirm: (confirmation: Confirmation) => void }) {
  const loaded = botsStore.use((current) => current.get(snapshot.place))
  const [failure, setFailure] = useState<string | null>(null)
  const providers = loaded?.providers ?? null
  const error = failure ?? loaded?.providersError ?? null
  return (
    <SettingsGroup data-providers={snapshot.place} title={snapshot.label}>
      {providers === null && error === null ? <p className="py-2.5 text-text-secondary">Checking…</p> : null}
      {(providers ?? []).map((provider) => (
        <ProviderRow key={provider.id} provider={provider} snapshot={snapshot} onConfirm={onConfirm} onFailure={setFailure} />
      ))}
      {error === null ? null : (
        <p className="py-2 break-words text-text-destructive" role="alert">
          {error}
        </p>
      )}
    </SettingsGroup>
  )
}

export function ProvidersSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  const placeKey = connected.map((snapshot) => snapshot.place).join(",")
  const [checking, setChecking] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    for (const place of placeKey === "" ? [] : placeKey.split(",")) void loadProviders(place)
  }, [placeKey])
  return (
    <div className="max-w-2xl" data-settings="providers">
      <SectionTitle detail="The agent programs persistent agents run on. Each machine is checked for the program, its login and its vault entries." title="Providers" />
      <SettingsGroup title="Machines">
        <SettingsRow detail="Looks for each provider again on every connected machine." icon={<RiRefreshLine size={16} />} title="Check again">
          <Button
            aria-busy={checking || undefined}
            disabled={checking}
            size="small"
            leadingIcon={checking ? PendingGlyph : undefined}
            onClick={() => {
              setChecking(true)
              void Promise.allSettled(connected.map((snapshot) => checkProviders(snapshot.place))).finally(() => {
                setChecking(false)
              })
            }}
          >
            {checking ? "Checking…" : "Check again"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <ComposableUiSetting places={connected} />
      {connected.length === 0 ? <p className="text-text-secondary">No machine is connected.</p> : null}
      {connected.map((snapshot) => (
        <PlaceProviders
          key={snapshot.place}
          snapshot={snapshot}
          onConfirm={(next) => {
            setConfirmation(next)
            setConfirming(true)
          }}
        />
      ))}
      <ConfirmDialog confirmation={confirmation} open={confirming} onOpenChange={setConfirming} />
    </div>
  )
}
