import { RiEyeLine, RiEyeOffLine } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Textarea } from "@/components/base/textarea/textarea"
import { PendingGlyph } from "@/components/pending-glyph"
import { addVaultEntry, updateVaultEntry, type PlaceId, type VaultEntry } from "@/lib/ipc"

function save(place: PlaceId, editing: VaultEntry | null, fields: VaultEntry, password: string): Promise<void> {
  if (editing === null) return addVaultEntry(place, { ...fields, password })
  return updateVaultEntry(place, editing.name, { ...fields, password: password === "" ? null : password })
}

export function EntryForm({
  place,
  editing,
  initialName,
  onSaved,
}: {
  place: PlaceId
  editing: VaultEntry | null
  initialName: string
  onSaved: (name: string) => void
}) {
  const [name, setName] = useState(editing?.name ?? initialName)
  const [user, setUser] = useState(editing?.user ?? "")
  const [password, setPassword] = useState("")
  const [note, setNote] = useState(editing?.note ?? "")
  const [passwordShown, setPasswordShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useModalClose()
  const ready = name.trim() !== "" && (editing !== null || password !== "") && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      await save(place, editing, { name: name.trim(), user, note }, password)
      onSaved(name.trim())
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
      <ModalBody className="flex flex-col gap-3">
        <Input autoFocus label="Name" name="name" placeholder="github" value={name} onChange={setName} />
        <Input autoComplete="off" label="User" name="user" placeholder="octocat" value={user} onChange={setUser} />
        <Input
          autoComplete="new-password"
          label="Password"
          name="password"
          placeholder={editing === null ? "" : "Unchanged"}
          spellCheck="false"
          trailingAddon={
            <Button
              aria-label={passwordShown ? "Hide password" : "Show password"}
              iconOnly
              leadingIcon={passwordShown ? RiEyeOffLine : RiEyeLine}
              size="xs"
              variant="quiet"
              onClick={() => {
                setPasswordShown((shown) => !shown)
              }}
            />
          }
          type={passwordShown ? "text" : "password"}
          value={password}
          onChange={setPassword}
        />
        <Textarea label="Note" name="note" rows={3} value={note} onChange={setNote} />
        {error !== null ? (
          <p className="break-words text-text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? "Saving…" : "Save"}
        </Button>
      </ModalFooter>
    </form>
  )
}

export function EntryDialog({
  open,
  place,
  placeLabel,
  editing,
  initialName,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  place: PlaceId
  placeLabel: string
  editing: VaultEntry | null
  initialName: string
  onOpenChange: (open: boolean) => void
  onSaved: (name: string) => void
}) {
  return (
    <Modal isOpen={open} size="sm" onOpenChange={onOpenChange}>
      <ModalHeader title={editing === null ? `New entry in ${placeLabel}` : `Edit ${editing.name}`} />
      <EntryForm editing={editing} initialName={initialName} place={place} onSaved={onSaved} />
    </Modal>
  )
}
