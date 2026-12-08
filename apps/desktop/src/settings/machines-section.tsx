import { useEffect, useState } from "react"

import { CheckIcon } from "@/components/animate-ui/icons/check"
import { CopyIcon } from "@/components/animate-ui/icons/copy"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { PlaceIcon } from "@/components/place-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { keepPlaces, shownBotStore } from "@/bots/store"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import {
  addRemoteHost,
  isLocalPlace,
  localTailscaleAddress,
  reconnectPlace,
  removeRemoteHost,
  setLocalRemoteAccess,
  updateRemoteHost,
  writeClipboardText,
  type PlaceId,
  type PlaceSnapshot,
  type Settings,
} from "@/lib/ipc"
import { canReconnect, placeAddress, placeDot, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore, removePlace, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

type Notice = { tone: "ok" | "error"; text: string }

function isPlaceKey(place: PlaceId): (key: SessionKey) => boolean {
  const prefix = `${place}:`
  return (key) => key.startsWith(prefix)
}

function prunePlace(place: PlaceId): void {
  const gone = isPlaceKey(place)
  pruneGone(gone)
  disposeGone(gone)
  if (shownBotStore.get()?.place === place) shownBotStore.set(null)
}

function machineDetail(snapshot: PlaceSnapshot, settings: Settings): string {
  const address = placeAddress(snapshot.place, settings)
  if (snapshot.status.kind !== "connected") return address
  return `${address} · daemon ${snapshot.status.daemonVersion} · protocol ${String(settings.protocolVersion)}`
}

function configuredAddress(snapshot: PlaceSnapshot, settings: Settings): string {
  if (isLocalPlace(snapshot.place)) return ""
  const host = settings.hosts.find((candidate) => candidate.id === snapshot.place)
  if (host !== undefined) return host.address
  return snapshot.place === "host" ? (settings.host?.address ?? "") : ""
}

function configuredName(snapshot: PlaceSnapshot, settings: Settings): string {
  const host = settings.hosts.find((candidate) => candidate.id === snapshot.place)
  if (host !== undefined) return host.name ?? snapshot.label
  if (snapshot.place === "host") return settings.host?.name ?? snapshot.label
  return snapshot.label
}

function MachineRow({
  snapshot,
  settings,
  onSaved,
  onNotice,
}: {
  snapshot: PlaceSnapshot
  settings: Settings
  onSaved: () => void
  onNotice: (notice: Notice) => void
}) {
  const [editOpen, setEditOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [address, setAddress] = useState(() => configuredAddress(snapshot, settings))
  const [name, setName] = useState(() => configuredName(snapshot, settings))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remote = !isLocalPlace(snapshot.place)
  const editable = snapshot.status.kind !== "invalid" || settings.hosts.some((host) => host.id === snapshot.place)

  const confirmation: Confirmation = {
    title: `Remove ${snapshot.label}?`,
    detail: `This machine is removed from Mango. Its sessions and terminals close. This cannot be undone.`,
    action: "Remove",
    run: async () => {
      await removeRemoteHost(snapshot.place)
      removePlace(snapshot.place)
      prunePlace(snapshot.place)
      keepPlaces(placesStore.get().places.map((place) => place.place))
      onNotice({ tone: "ok", text: `${snapshot.label} removed.` })
      onSaved()
    },
  }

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
      {remote && canReconnect(snapshot) ? (
        <Button
          aria-label={`Reconnect ${snapshot.label}`}
          data-machine-reconnect={snapshot.place}
          size="icon-xs"
          title="Reconnect"
          type="button"
          variant="ghost"
          onClick={() => {
            reconnectPlace(snapshot.place).catch((failure: unknown) => {
              onNotice({ tone: "error", text: String(failure) })
            })
          }}
        >
          <RefreshCwIcon size={13} />
        </Button>
      ) : null}
      {remote && editable ? (
        <>
          <Button
            aria-label={`Edit ${snapshot.label}`}
            data-machine-edit={snapshot.place}
            size="icon-xs"
            title="Edit"
            type="button"
            variant="ghost"
            onClick={() => {
              setAddress(configuredAddress(snapshot, settings))
              setName(configuredName(snapshot, settings))
              setError(null)
              setEditOpen(true)
            }}
          >
            <PencilIcon size={13} />
          </Button>
          <Button
            aria-label={`Remove ${snapshot.label}`}
            data-machine-remove={snapshot.place}
            size="icon-xs"
            title="Remove"
            type="button"
            variant="ghost"
            onClick={() => {
              setRemoveOpen(true)
            }}
          >
            <Trash2Icon size={13} />
          </Button>
          <Dialog open={editOpen} onOpenChange={setEditOpen}>
            <DialogContent className="w-[420px] p-5">
              <DialogTitle className="mb-3 text-[15px] font-medium">Edit {snapshot.label}</DialogTitle>
              <form
                className="flex flex-col gap-3"
                data-machine-form="edit"
                onSubmit={(event) => {
                  event.preventDefault()
                  setBusy(true)
                  setError(null)
                  updateRemoteHost(snapshot.place, address.trim(), name.trim()).then(
                    (moved) => {
                      if (moved) prunePlace(snapshot.place)
                      onNotice({ tone: "ok", text: moved ? "Saved. Reconnecting." : "Saved." })
                      setBusy(false)
                      setEditOpen(false)
                      onSaved()
                    },
                    (failure: unknown) => {
                      setError(String(failure))
                      setBusy(false)
                    },
                  )
                }}
              >
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-muted-foreground">Name</span>
                  <Input
                    name="name"
                    placeholder="Mac"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value)
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-muted-foreground">Tailscale IP or address</span>
                  <Input
                    name="address"
                    placeholder="100.64.0.7 or 100.64.0.7:4433"
                    value={address}
                    onChange={(event) => {
                      setAddress(event.target.value)
                    }}
                  />
                </label>
                {error !== null ? (
                  <p className="text-[12px] break-words text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="mt-1 flex justify-end gap-2">
                  <DialogClose render={<Button type="button" variant="ghost" />}>Cancel</DialogClose>
                  <Button aria-busy={busy || undefined} disabled={busy || address.trim() === ""} type="submit">
                    {busy ? <LoaderIcon animate loop size={13} /> : null}
                    {busy ? "Saving…" : "Save"}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
          <ConfirmDialog confirmation={confirmation} open={removeOpen} onOpenChange={setRemoveOpen} />
        </>
      ) : null}
    </SettingsRow>
  )
}

function AddMachineDialog({
  open,
  onOpenChange,
  onSaved,
  onNotice,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
  onNotice: (notice: Notice) => void
}) {
  const [address, setAddress] = useState("")
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = () => {
    setAddress("")
    setName("")
    setBusy(false)
    setError(null)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="w-[420px] p-5">
        <DialogTitle className="mb-3 text-[15px] font-medium">Add machine</DialogTitle>
        <form
          className="flex flex-col gap-3"
          data-machine-form="add"
          onSubmit={(event) => {
            event.preventDefault()
            setBusy(true)
            setError(null)
            addRemoteHost(address.trim(), name.trim()).then(
              () => {
                reset()
                onOpenChange(false)
                onNotice({ tone: "ok", text: "Machine added." })
                onSaved()
              },
              (failure: unknown) => {
                setError(String(failure))
                setBusy(false)
              },
            )
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">Name</span>
            <Input
              name="name"
              placeholder="Mac"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">Tailscale IP or address</span>
            <Input
              name="address"
              placeholder="100.64.0.7 or 100.64.0.7:4433"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
              }}
            />
          </label>
          {error !== null ? (
            <p className="text-[12px] break-words text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-1 flex justify-end gap-2">
            <DialogClose render={<Button type="button" variant="ghost" />}>Cancel</DialogClose>
            <Button aria-busy={busy || undefined} disabled={busy || address.trim() === ""} type="submit">
              {busy ? <LoaderIcon animate loop size={13} /> : null}
              {busy ? "Adding…" : "Add machine"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RemoteAccessGroup({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [pending, setPending] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const remoteAccess = saving ? (pending ?? settings.localRemoteAccess) : settings.localRemoteAccess
  const [tailscaleAddress, setTailscaleAddress] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState<Notice | null>(null)

  useEffect(() => {
    let active = true
    localTailscaleAddress().then(
      (address) => {
        if (active) setTailscaleAddress(address)
      },
      () => {
        if (active) setTailscaleAddress(null)
      },
    )
    return () => {
      active = false
    }
  }, [remoteAccess])

  const copy = async () => {
    if (tailscaleAddress === null) return
    await writeClipboardText(tailscaleAddress)
    setCopied(true)
    setTimeout(() => {
      setCopied(false)
    }, 1500)
  }

  return (
    <SettingsGroup title="Remote access">
      <SettingsRow
        detail="Allow your other devices on Tailscale to connect to this computer's local daemon."
        icon={<GlobeIcon size={16} />}
        title="Remote access over Tailscale"
      >
        <Switch
          aria-label="Remote access over Tailscale"
          checked={remoteAccess}
          disabled={saving}
          onCheckedChange={(next) => {
            setPending(next)
            setSaving(true)
            setMessage(null)
            setLocalRemoteAccess(next).then(
              (enabled) => {
                setPending(null)
                setMessage({ tone: "ok", text: enabled ? "Remote access enabled." : "Remote access disabled." })
                setSaving(false)
                onSaved()
              },
              (failure: unknown) => {
                setPending(null)
                setMessage({ tone: "error", text: String(failure) })
                setSaving(false)
              },
            )
          }}
        />
      </SettingsRow>
      <p className="pb-2 text-[12px] text-muted-foreground">
        Toggling restarts the local daemon. Running sessions keep running.
      </p>
      {remoteAccess || tailscaleAddress !== null ? (
        <SettingsRow
          detail="Add this address on another device in Settings > Machines to access this computer over Tailscale."
          icon={<CopyIcon size={16} />}
          title="Tailscale address"
        >
          <span className="font-mono text-[12px]" data-tailscale-address>
            {tailscaleAddress ?? "Tailscale not detected"}
          </span>
          <Button
            aria-label="Copy Tailscale address"
            disabled={tailscaleAddress === null}
            size="xs"
            type="button"
            variant="outline"
            onClick={() => {
              void copy()
            }}
          >
            {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </SettingsRow>
      ) : null}
      {message !== null ? (
        <p
          className={cn("py-2 text-[12px]", message.tone === "error" ? "text-destructive" : "text-emerald-400")}
          data-remote-access-result={message.tone}
          role="status"
        >
          {message.text}
        </p>
      ) : null}
    </SettingsGroup>
  )
}

export function MachinesSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  const [addOpen, setAddOpen] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const hasLocal = places.some((snapshot) => isLocalPlace(snapshot.place))
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="Manage connected machines and remote access." title="Machines" />
      {settings.hostError !== null ? (
        <p className="mb-3 text-[12px] break-words text-destructive" data-host-error role="alert">
          {settings.hostError}
        </p>
      ) : null}
      {notice !== null ? (
        <p
          className={cn("mb-3 text-[12px]", notice.tone === "error" ? "text-destructive" : "text-emerald-400")}
          data-machines-result={notice.tone}
          role="status"
        >
          {notice.text}
        </p>
      ) : null}
      <SettingsGroup title="Machines">
        {places.map((snapshot) => (
          <MachineRow key={snapshot.place} settings={settings} snapshot={snapshot} onNotice={setNotice} onSaved={onSaved} />
        ))}
      </SettingsGroup>
      <div className="mb-6 flex justify-end">
        <Button
          data-add-machine
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            setAddOpen(true)
          }}
        >
          <PlusIcon data-icon="inline-start" size={13} />
          Add machine
        </Button>
      </div>
      <AddMachineDialog open={addOpen} onNotice={setNotice} onOpenChange={setAddOpen} onSaved={onSaved} />
      {hasLocal ? <RemoteAccessGroup settings={settings} onSaved={onSaved} /> : null}
    </div>
  )
}