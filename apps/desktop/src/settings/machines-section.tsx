import { useState } from "react"

import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { PlaceIcon } from "@/components/place-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { HaloInput } from "@/components/ui/halo-input"
import { saveHost, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { placeAddress, placeDot, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

function isHostKey(key: SessionKey): boolean {
  return key.startsWith("host:")
}

function machineDetail(snapshot: PlaceSnapshot, settings: Settings): string {
  const address = placeAddress(snapshot.place, settings)
  if (snapshot.status.kind !== "connected") return address
  return `${address} · daemon ${snapshot.status.daemonVersion} · protocol ${String(settings.protocolVersion)}`
}

function MachineRow({ snapshot, settings }: { snapshot: PlaceSnapshot; settings: Settings }) {
  return (
    <SettingsRow
      data-machine={snapshot.place}
      detail={machineDetail(snapshot, settings)}
      icon={<PlaceIcon place={snapshot.place} size={16} />}
      title={snapshot.label}
    >
      <Badge variant="outline">
        <span className={cn("size-1.5 rounded-full", placeDot(snapshot))} />
        {placeText(snapshot)}
      </Badge>
    </SettingsRow>
  )
}

function HostForm({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [address, setAddress] = useState(settings.host?.address ?? "")
  const [name, setName] = useState(settings.host?.name ?? "")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const changed = address.trim() !== (settings.host?.address ?? "") || name.trim() !== (settings.host?.name ?? "")
  return (
    <form
      data-host-form
      onSubmit={(event) => {
        event.preventDefault()
        setBusy(true)
        saveHost(address, name)
          .then(
            (moved) => {
              if (moved) {
                pruneGone(isHostKey)
                disposeGone(isHostKey)
              }
              setResult({ ok: true, text: moved ? "Saved. Reconnecting." : "Saved." })
              onSaved()
            },
            (error: unknown) => {
              setResult({ ok: false, text: String(error) })
            },
          )
          .finally(() => {
            setBusy(false)
          })
      }}
    >
      <SettingsGroup title="Host connection">
        <SettingsRow
          detail="A new address reconnects at once and closes the panes of the previous host."
          icon={<GlobeIcon size={16} />}
          render={<label />}
          title="Address"
        >
          <HaloInput
            name="address"
            placeholder="100.64.0.7 or 100.64.0.7:4433"
            shellClassName="w-64"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value)
            }}
          />
        </SettingsRow>
        <SettingsRow detail="Written to ~/.config/mango/config.toml." icon={<PencilIcon size={16} />} render={<label />} title="Name">
          <HaloInput
            name="name"
            placeholder="host"
            shellClassName="w-64"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      {settings.hostError ? <p className="mb-3 text-destructive">{settings.hostError}</p> : null}
      <div className="flex items-center justify-end gap-3">
        {result ? (
          <span className={result.ok ? "text-emerald-400" : "text-destructive"} data-host-result={result.ok ? "ok" : "error"}>
            {result.text}
          </span>
        ) : null}
        <Button aria-busy={busy || undefined} disabled={!changed || address.trim() === "" || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  )
}

export function MachinesSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="Each machine this app talks to, and the Host connection." title="Machines" />
      <SettingsGroup title="Machines">
        {places.map((snapshot) => (
          <MachineRow key={snapshot.place} settings={settings} snapshot={snapshot} />
        ))}
      </SettingsGroup>
      <HostForm settings={settings} onSaved={onSaved} />
    </div>
  )
}
