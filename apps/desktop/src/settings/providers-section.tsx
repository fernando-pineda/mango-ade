import { useEffect, useState } from "react"

import { newAgent } from "@/actions"
import type { Provider } from "@/bots/ipc"
import { botsStore, checkProviders, loadProviders, setProviderEnabled } from "@/bots/store"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { CheckIcon } from "@/components/animate-ui/icons/check"
import { CopyIcon } from "@/components/animate-ui/icons/copy"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import { placeIdSchema, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore } from "@/state/places"
import { vaultRequestStore, viewStore } from "@/state/view"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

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
    <span className="flex items-center gap-1" data-provider-command="">
      <code className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground" title={command}>
        {command}
      </code>
      <button
        aria-label="Copy the command"
        className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        title="Copy"
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(command)
        }}
      >
        <CopyIcon animateOnHover size={12} />
      </button>
      <button
        aria-label="Run the command in a new terminal"
        className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        title="Run in a new terminal"
        type="button"
        onClick={() => {
          void newAgent(place, name, null, command)
        }}
      >
        <TerminalIcon animateOnHover size={12} />
      </button>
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
      <span key={login.name} className="mt-1 flex flex-col gap-0.5">
        <span>
          <span className="text-foreground">{login.name}</span>
          {login.description === "" ? null : ` · ${login.description}`}
        </span>
        <CommandLine command={commandText(login.command)} name={`${provider.label} login`} place={place} />
      </span>
    ))
  }
  return <span>{toolsNote(provider)}</span>
}

function statusIcon(status: Provider["status"]) {
  if (status.state === "ready") return <CheckIcon size={16} />
  if (status.state === "turned-off") return <BotIcon size={16} />
  return <TriangleAlertIcon size={16} />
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
          <span className={cn(line.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{line.text}</span>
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
            size="sm"
            type="button"
            variant="outline"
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
          checked={status.state !== "turned-off"}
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
      {providers === null && error === null ? <p className="py-2.5 text-muted-foreground">Checking…</p> : null}
      {(providers ?? []).map((provider) => (
        <ProviderRow key={provider.id} provider={provider} snapshot={snapshot} onConfirm={onConfirm} onFailure={setFailure} />
      ))}
      {error === null ? null : (
        <p className="py-2 break-words text-destructive" role="alert">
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
    for (const place of placeIdSchema.options.filter((option) => placeKey.split(",").includes(option))) void loadProviders(place)
  }, [placeKey])
  return (
    <div className="max-w-2xl" data-settings="providers">
      <SectionTitle detail="The agent programs bots run on. Each machine is checked for the program, its login and its vault entries." title="Providers" />
      <SettingsGroup title="Machines">
        <SettingsRow detail="Looks for each provider again on every connected machine." icon={<RefreshCwIcon size={16} />} title="Check again">
          <Button
            aria-busy={checking || undefined}
            disabled={checking}
            size="sm"
            type="button"
            onClick={() => {
              setChecking(true)
              void Promise.allSettled(connected.map((snapshot) => checkProviders(snapshot.place))).finally(() => {
                setChecking(false)
              })
            }}
          >
            {checking ? <LoaderIcon animate loop size={13} /> : null}
            {checking ? "Checking…" : "Check again"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {connected.length === 0 ? <p className="text-muted-foreground">No machine is connected.</p> : null}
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
