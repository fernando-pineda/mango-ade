import { RiAddLine, RiCheckLine, RiDeleteBinLine, RiFileCopyLine, RiGlobalLine, RiPencilLine, RiRefreshLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { PlaceIcon } from "@/components/place-icon"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Switch } from "@/components/base/switch/switch"
import { PendingGlyph } from "@/components/pending-glyph"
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
import { cx } from "@/utils/cx"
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

function MachineFormFields({
  form,
  name,
  address,
  error,
  busy,
  busyLabel,
  submitLabel,
  onNameChange,
  onAddressChange,
  onSubmit,
}: {
  form: "add" | "edit"
  name: string
  address: string
  error: string | null
  busy: boolean
  busyLabel: string
  submitLabel: string
  onNameChange: (name: string) => void
  onAddressChange: (address: string) => void
  onSubmit: () => void
}) {
  const close = useModalClose()
  return (
    <form
      className="flex min-h-0 flex-col"
      data-machine-form={form}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <ModalBody className="flex flex-col gap-3">
        <Input label="Name" name="name" placeholder="Mac" value={name} onChange={onNameChange} />
        <Input label="Tailscale IP or address" name="address" placeholder="100.64.0.7 or 100.64.0.7:4433" value={address} onChange={onAddressChange} />
        {error !== null ? (
          <p className="break-words text-body-2-regular text-text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={busy || address.trim() === ""} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? busyLabel : submitLabel}
        </Button>
      </ModalFooter>
    </form>
  )
}

function MachineFormModal({
  open,
  title,
  onOpenChange,
  ...fields
}: Parameters<typeof MachineFormFields>[0] & { open: boolean; title: string; onOpenChange: (open: boolean) => void }) {
  return (
    <Modal isOpen={open} size="sm" onOpenChange={onOpenChange}>
      <ModalHeader title={title} />
      <MachineFormFields {...fields} />
    </Modal>
  )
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
      <Chip className="gap-1.5" color="neutral" variant="caption">
        <span className={cx("size-1.5 rounded-full", placeDot(snapshot))} />
        {placeText(snapshot)}
      </Chip>
      {remote && canReconnect(snapshot) ? (
        <Button
          aria-label={`Reconnect ${snapshot.label}`}
          data-machine-reconnect={snapshot.place}
          title="Reconnect"
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={RiRefreshLine}
          onClick={() => {
            reconnectPlace(snapshot.place).catch((failure: unknown) => {
              onNotice({ tone: "error", text: String(failure) })
            })
          }}
        />
      ) : null}
      {remote && editable ? (
        <>
          <Button
            aria-label={`Edit ${snapshot.label}`}
            data-machine-edit={snapshot.place}
            title="Edit"
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={RiPencilLine}
            onClick={() => {
              setAddress(configuredAddress(snapshot, settings))
              setName(configuredName(snapshot, settings))
              setError(null)
              setEditOpen(true)
            }}
          />
          <Button
            aria-label={`Remove ${snapshot.label}`}
            data-machine-remove={snapshot.place}
            title="Remove"
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={RiDeleteBinLine}
            onClick={() => {
              setRemoveOpen(true)
            }}
          />
          <MachineFormModal
            busy={busy}
            busyLabel="Saving…"
            error={error}
            form="edit"
            name={name}
            address={address}
            open={editOpen}
            submitLabel="Save"
            title={`Edit ${snapshot.label}`}
            onAddressChange={setAddress}
            onNameChange={setName}
            onOpenChange={setEditOpen}
            onSubmit={() => {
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
          />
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
    <MachineFormModal
      busy={busy}
      busyLabel="Adding…"
      error={error}
      form="add"
      name={name}
      address={address}
      open={open}
      submitLabel="Add machine"
      title="Add machine"
      onAddressChange={setAddress}
      onNameChange={setName}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
      onSubmit={() => {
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
    />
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
        icon={<RiGlobalLine size={16} />}
        title="Remote access over Tailscale"
      >
        <Switch
          aria-label="Remote access over Tailscale"
          isSelected={remoteAccess}
          isDisabled={saving}
          onChange={(next) => {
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
      <p className="py-2.5 pe-3 text-body-2-regular text-text-tertiary">Toggling restarts the local daemon. Running sessions keep running.</p>
      {remoteAccess || tailscaleAddress !== null ? (
        <SettingsRow
          detail="Add this address on another device in Settings > Machines to access this computer over Tailscale."
          icon={<RiFileCopyLine size={16} />}
          title="Tailscale address"
        >
          <span className="font-mono text-body-2-regular" data-tailscale-address>
            {tailscaleAddress ?? "Tailscale not detected"}
          </span>
          <Button
            aria-label="Copy Tailscale address"
            disabled={tailscaleAddress === null}
            leadingIcon={copied ? RiCheckLine : RiFileCopyLine}
            size="small"
            variant="secondary"
            onClick={() => {
              void copy()
            }}
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        </SettingsRow>
      ) : null}
      {message !== null ? (
        <p
          className={cx("py-2 text-body-2-regular", message.tone === "error" ? "text-text-destructive" : "text-state-success-text")}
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
        <p className="mb-3 text-body-2-regular break-words text-text-destructive" data-host-error role="alert">
          {settings.hostError}
        </p>
      ) : null}
      {notice !== null ? (
        <p
          className={cx("mb-3 text-body-2-regular", notice.tone === "error" ? "text-text-destructive" : "text-state-success-text")}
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
          variant="secondary"
          size="small"
          leadingIcon={RiAddLine}
          onClick={() => {
            setAddOpen(true)
          }}
        >
          Add machine
        </Button>
      </div>
      <AddMachineDialog open={addOpen} onNotice={setNotice} onOpenChange={setAddOpen} onSaved={onSaved} />
      {hasLocal ? <RemoteAccessGroup settings={settings} onSaved={onSaved} /> : null}
    </div>
  )
}