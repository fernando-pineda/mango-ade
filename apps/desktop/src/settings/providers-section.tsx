import { useEffect, useState } from "react"
import { Button, CopyButton, IconButton, Text, ToggleSwitch } from "rift-ds"

import { newAgent } from "@/actions"
import type { Provider } from "@/bots/ipc"
import { botsStore, checkProviders, loadProviders, setProviderEnabled } from "@/bots/store"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { placesStore } from "@/state/places"
import { vaultRequestStore, viewStore } from "@/state/view"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

type Line = { text: string; tone: "muted" | "error" }

const PLAIN_ARG = /^[\w@%+=:,./-]+$/

function commandText(command: readonly string[]): string {
  return command.map((arg) => (PLAIN_ARG.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(" ")
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? ""
}

function CommandLine({ place, name, command }: { place: PlaceId; name: string; command: string }) {
  return (
    <span className="settings-inline-tight" data-provider-command="">
      <Text truncate as="span" className="settings-fill" tier="code" title={command}>
        {command}
      </Text>
      <CopyButton iconOnly copyLabel="Copy the command" copyText="Copy" size="compact" value={command} variant="tertiary" />
      <IconButton
        icon="terminal"
        label="Run the command in a new terminal"
        size="compact"
        tooltip="Run in a new terminal"
        variant="tertiary"
        onClick={() => {
          void newAgent(place, name, null, command)
        }}
      />
    </span>
  )
}

function toolsNote(provider: Provider): string {
  return provider.restricted ? "Acts only through Mango's bot tools." : "Keeps its own shell and file tools."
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
    case "needs-login":
      return { text: `log in on ${placeLabel}, then check again`, tone: "muted" }
    case "vault-unreadable":
    case "cannot-start":
      return { text: `Failed: ${firstLine(status.error)}`, tone: "error" }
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
    if (status.logins.length === 0) return <span>It names no login command.</span>
    return status.logins.map((login) => (
      <span key={login.name} className="settings-login-list">
        <span>
          <Text as="span" tier="caption">
            {login.name}
          </Text>
          {login.description === "" ? null : ` · ${login.description}`}
        </span>
        <CommandLine command={commandText(login.command)} name={`${provider.label} login`} place={place} />
      </span>
    ))
  }
  return <span>{toolsNote(provider)}</span>
}

function statusIcon(status: Provider["status"]): string {
  if (status.state === "ready") return "check"
  if (status.state === "turned-off") return "smart_toy"
  return "warning"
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
        <span className="settings-stack-tight">
          <Text as="span" tier="caption" tone={line.tone === "error" ? "error" : "neutral"}>
            {line.text}
          </Text>
          <Extra place={place} provider={provider} />
        </span>
      }
      icon={statusIcon(status)}
      title={provider.label}
    >
      <span className="settings-inline-wide">
        {status.state === "needs-vault-entry" ? (
          <Button
            data-provider-vault={status.entry}
            label="Open Vault"
            size="compact"
            variant="secondary"
            onClick={() => {
              vaultRequestStore.set({ place, name: status.entry })
              viewStore.set("vault")
            }}
          />
        ) : null}
        <ToggleSwitch
          aria-label={`Turn on ${provider.label}`}
          checked={status.state !== "turned-off"}
          showLabel={false}
          onCheckedChange={(checked) => {
            if (checked && !provider.restricted) {
              onConfirm({
                title: `Turn on ${provider.label}?`,
                detail: "It keeps its own shell and file tools, so a bot that uses it can run any command and read any file as you.",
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
      {providers === null && error === null ? (
        <Text tier="paragraph-sm" tone="neutral">
          Checking…
        </Text>
      ) : null}
      {(providers ?? []).map((provider) => (
        <ProviderRow key={provider.id} provider={provider} snapshot={snapshot} onConfirm={onConfirm} onFailure={setFailure} />
      ))}
      {error === null ? null : (
        <Text className="settings-wrap" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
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
    <div className="settings-section" data-settings="providers">
      <SectionTitle detail="The agent programs bots run on. Each machine is checked for the program, its login and its vault entries." title="Providers" />
      <SettingsGroup title="Machines">
        <SettingsRow detail="Looks for each provider again on every connected machine." icon="refresh" title="Check again">
          <Button
            label={checking ? "Checking…" : "Check again"}
            loading={checking}
            size="compact"
            onClick={() => {
              setChecking(true)
              void Promise.allSettled(connected.map((snapshot) => checkProviders(snapshot.place))).finally(() => {
                setChecking(false)
              })
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      {connected.length === 0 ? (
        <Text tier="paragraph-sm" tone="neutral">
          No machine is connected.
        </Text>
      ) : null}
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
