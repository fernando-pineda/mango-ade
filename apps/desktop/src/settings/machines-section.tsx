import { useState } from "react"

import { Detail } from "@/components/detail"
import { HaloButton } from "@/components/ui/halo-button"
import { HaloInput } from "@/components/ui/halo-input"
import { saveHost, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { placeAddress, placeDot, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

import { Panel, SectionTitle } from "./section"

function isHostKey(key: SessionKey): boolean {
  return key.startsWith("host:")
}

function MachinePanel({ snapshot, settings }: { snapshot: PlaceSnapshot; settings: Settings }) {
  return (
    <Panel data-machine={snapshot.place}>
      <div className="flex items-center gap-2">
        <span className={cn("size-1.5 rounded-full", placeDot(snapshot))} />
        <span className="font-medium">{snapshot.label}</span>
        <span className="text-muted-foreground">{placeText(snapshot)}</span>
      </div>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <Detail label="Address" value={placeAddress(snapshot.place, settings)} />
        {snapshot.status.kind === "connected" ? (
          <>
            <Detail label="Daemon version" value={snapshot.status.daemonVersion} />
            <Detail label="Protocol" value={String(settings.protocolVersion)} />
          </>
        ) : null}
      </dl>
    </Panel>
  )
}

function HostForm({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [address, setAddress] = useState(settings.host?.address ?? "")
  const [name, setName] = useState(settings.host?.name ?? "")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const changed = address.trim() !== (settings.host?.address ?? "") || name.trim() !== (settings.host?.name ?? "")
  return (
    <Panel data-host-form>
      <span className="font-medium">Host</span>
      <p className="text-[12px] text-muted-foreground">
        Written to ~/.config/mango/config.toml. A new address reconnects at once and closes the panes of the previous host.
      </p>
      {settings.hostError ? <p className="text-destructive">{settings.hostError}</p> : null}
      <form
        className="flex flex-col gap-2"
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
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">Address</span>
          <HaloInput
            name="address"
            placeholder="100.64.0.7 or 100.64.0.7:4433"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value)
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">Name</span>
          <HaloInput
            name="name"
            placeholder="host"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>
        <div className="flex items-center gap-3">
          <HaloButton disabled={!changed || address.trim() === ""} isLoading={busy} loadingText="Saving…" type="submit">
            Save
          </HaloButton>
          {result ? (
            <span className={result.ok ? "text-emerald-400" : "text-destructive"} data-host-result={result.ok ? "ok" : "error"}>
              {result.text}
            </span>
          ) : null}
        </div>
      </form>
    </Panel>
  )
}

export function MachinesSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="Each machine this app talks to, and the Host connection." title="Machines" />
      {places.map((snapshot) => (
        <MachinePanel key={snapshot.place} settings={settings} snapshot={snapshot} />
      ))}
      <HostForm settings={settings} onSaved={onSaved} />
    </div>
  )
}
