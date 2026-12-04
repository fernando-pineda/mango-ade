import { useEffect, useId, useState } from "react"
import { Badge, Button, Dialog, IconButton, Input, Text, ToggleSwitch } from "rift-ds"

import { PlaceIcon } from "@/components/place-icon"
import { clearPlaceBotQueues } from "@/bots/queue"
import { keepPlaces, shownBotStore } from "@/bots/store"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import {
  addRemoteHost,
  isLocalPlace,
  localTailscaleAddress,
  removeRemoteHost,
  setLocalRemoteAccess,
  updateRemoteHost,
  writeClipboardText,
  type PlaceId,
  type PlaceSnapshot,
  type Settings,
} from "@/lib/ipc"
import { useFieldId } from "@/lib/field-id"
import { placeAddress, placeVariant, placeText } from "@/lib/place-status"
import { placesStore, removePlace, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

type Notice = { tone: "ok" | "error"; text: string }

const NOTICE_TONE = { ok: "positive", error: "error" } as const

function isPlaceKey(place: PlaceId): (key: SessionKey) => boolean {
  const prefix = `${place}:`
  return (key) => key.startsWith(prefix)
}

function prunePlace(place: PlaceId): void {
  const gone = isPlaceKey(place)
  pruneGone(gone)
  disposeGone(gone)
  clearPlaceBotQueues(place)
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
  onEdit,
  onRemove,
  onSaved,
  onNotice,
}: {
  snapshot: PlaceSnapshot
  settings: Settings
  onEdit: (snapshot: PlaceSnapshot) => void
  onRemove: (confirmation: Confirmation) => void
  onSaved: () => void
  onNotice: (notice: Notice) => void
}) {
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
      icon={<PlaceIcon place={snapshot.place} />}
      title={snapshot.label}
    >
      <Badge label={placeText(snapshot)} variant={placeVariant(snapshot)} />
      {remote && editable ? (
        <>
          <IconButton
            data-machine-edit={snapshot.place}
            icon="edit"
            label={`Edit ${snapshot.label}`}
            size="compact"
            tooltip="Edit"
            variant="tertiary"
            onClick={() => {
              onEdit(snapshot)
            }}
          />
          <IconButton
            data-machine-remove={snapshot.place}
            icon="delete"
            label={`Remove ${snapshot.label}`}
            size="compact"
            tooltip="Remove"
            variant="tertiary"
            onClick={() => {
              onRemove(confirmation)
            }}
          />
        </>
      ) : null}
    </SettingsRow>
  )
}

type MachineForm = { place: PlaceId | null; title: string; name: string; address: string }

const ADD_FORM: MachineForm = { place: null, title: "Add machine", name: "", address: "" }

function MachineDialog({
  form,
  open,
  onOpenChange,
  onSubmit,
}: {
  form: MachineForm
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (address: string, name: string) => Promise<void>
}) {
  const fieldId = useFieldId()
  const formId = useId()
  const [address, setAddress] = useState(form.address)
  const [name, setName] = useState(form.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const adding = form.place === null

  return (
    <Dialog
      footer={
        <>
          <Button
            label="Cancel"
            variant="tertiary"
            onClick={() => {
              onOpenChange(false)
            }}
          />
          <Button
            disabled={address.trim() === ""}
            form={formId}
            label={busy ? (adding ? "Adding…" : "Saving…") : adding ? "Add machine" : "Save"}
            loading={busy}
            type="submit"
          />
        </>
      }
      open={open}
      size="sm"
      title={form.title}
      onOpenChange={onOpenChange}
    >
      <form
        className="settings-form"
        data-machine-form={adding ? "add" : "edit"}
        id={formId}
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          setError(null)
          onSubmit(address.trim(), name.trim()).then(
            () => {
              setBusy(false)
            },
            (failure: unknown) => {
              setError(String(failure))
              setBusy(false)
            },
          )
        }}
      >
        <Input
          autoFocus
          id={fieldId("name")}
          label="Name"
          name="name"
          placeholder="Mac"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
        <Input
          id={fieldId("tailscale-ip-or-address")}
          label="Tailscale IP or address"
          name="address"
          placeholder="100.64.0.7 or 100.64.0.7:4433"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value)
          }}
        />
        {error !== null ? (
          <Text className="settings-wrap" role="alert" tier="paragraph-sm" tone="error">
            {error}
          </Text>
        ) : null}
      </form>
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
        icon="language"
        title="Remote access over Tailscale"
      >
        <ToggleSwitch
          aria-label="Remote access over Tailscale"
          checked={remoteAccess}
          disabled={saving}
          showLabel={false}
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
      <Text tier="caption" tone="neutral">
        Toggling restarts the local daemon. Running sessions keep running.
      </Text>
      {remoteAccess || tailscaleAddress !== null ? (
        <SettingsRow
          detail="Add this address on another device in Settings > Machines to access this computer over Tailscale."
          icon="content_copy"
          title="Tailscale address"
        >
          <Text as="span" data-tailscale-address tier="code">
            {tailscaleAddress ?? "Tailscale not detected"}
          </Text>
          <Button
            aria-label="Copy Tailscale address"
            disabled={tailscaleAddress === null}
            iconLeft={copied ? "check" : "content_copy"}
            label={copied ? "Copied" : "Copy"}
            size="compact"
            variant="secondary"
            onClick={() => {
              void copy()
            }}
          />
        </SettingsRow>
      ) : null}
      {message !== null ? (
        <Text data-remote-access-result={message.tone} role="status" tier="paragraph-sm" tone={NOTICE_TONE[message.tone]}>
          {message.text}
        </Text>
      ) : null}
    </SettingsGroup>
  )
}

export function MachinesSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  const [dialog, setDialog] = useState({ open: false, key: 0, form: ADD_FORM })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [confirming, setConfirming] = useState(false)
  const hasLocal = places.some((snapshot) => isLocalPlace(snapshot.place))
  const openDialog = (form: MachineForm) => {
    setDialog((current) => ({ open: true, key: current.key + 1, form }))
  }
  const closeDialog = () => {
    setDialog((current) => ({ ...current, open: false }))
  }
  const submit = async (address: string, name: string) => {
    const { place } = dialog.form
    if (place === null) {
      await addRemoteHost(address, name)
      setNotice({ tone: "ok", text: "Machine added." })
    } else {
      const moved = await updateRemoteHost(place, address, name)
      if (moved) prunePlace(place)
      setNotice({ tone: "ok", text: moved ? "Saved. Reconnecting." : "Saved." })
    }
    closeDialog()
    onSaved()
  }
  return (
    <div className="settings-section">
      <SectionTitle detail="Manage connected machines and remote access." title="Machines" />
      {settings.hostError !== null ? (
        <Text className="settings-notice-error" data-host-error role="alert" tier="paragraph-sm" tone="error">
          {settings.hostError}
        </Text>
      ) : null}
      {notice !== null ? (
        <Text className="settings-notice" data-machines-result={notice.tone} role="status" tier="paragraph-sm" tone={NOTICE_TONE[notice.tone]}>
          {notice.text}
        </Text>
      ) : null}
      <SettingsGroup title="Machines">
        {places.map((snapshot) => (
          <MachineRow
            key={snapshot.place}
            settings={settings}
            snapshot={snapshot}
            onEdit={(target) => {
              openDialog({
                place: target.place,
                title: `Edit ${target.label}`,
                name: configuredName(target, settings),
                address: configuredAddress(target, settings),
              })
            }}
            onNotice={setNotice}
            onRemove={(next) => {
              setConfirmation(next)
              setConfirming(true)
            }}
            onSaved={onSaved}
          />
        ))}
      </SettingsGroup>
      <div className="settings-end-spaced">
        <Button
          data-add-machine
          iconLeft="add"
          label="Add machine"
          size="compact"
          variant="secondary"
          onClick={() => {
            openDialog(ADD_FORM)
          }}
        />
      </div>
      <MachineDialog
        key={dialog.key}
        form={dialog.form}
        open={dialog.open}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
        onSubmit={submit}
      />
      <ConfirmDialog confirmation={confirmation} open={confirming} onOpenChange={setConfirming} />
      {hasLocal ? <RemoteAccessGroup settings={settings} onSaved={onSaved} /> : null}
    </div>
  )
}
