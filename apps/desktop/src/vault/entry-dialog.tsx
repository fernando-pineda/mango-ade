import { useState } from "react"
import { Button, Dialog, IconButton, Input, Text, Textarea } from "rift-ds"

import { useFieldId } from "@/lib/field-id"
import { addVaultEntry, updateVaultEntry, type PlaceId, type VaultEntry } from "@/lib/ipc"

import "./vault.css"

function save(place: PlaceId, editing: VaultEntry | null, fields: VaultEntry, password: string): Promise<void> {
  if (editing === null) return addVaultEntry(place, { ...fields, password })
  return updateVaultEntry(place, editing.name, { ...fields, password: password === "" ? null : password })
}

export function EntryForm({
  place,
  editing,
  initialName,
  onSaved,
  onCancel,
}: {
  place: PlaceId
  editing: VaultEntry | null
  initialName: string
  onSaved: (name: string) => void
  onCancel: () => void
}) {
  const fieldId = useFieldId()
  const [name, setName] = useState(editing?.name ?? initialName)
  const [user, setUser] = useState(editing?.user ?? "")
  const [password, setPassword] = useState("")
  const [note, setNote] = useState(editing?.note ?? "")
  const [passwordShown, setPasswordShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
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
      className="vault-form"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Input autoFocus id={fieldId("name")} label="Name" name="name" placeholder="github" value={name} onChange={(event) => { setName(event.target.value) }} />
      <Input autoComplete="off" id={fieldId("user")} label="User" name="user" placeholder="octocat" value={user} onChange={(event) => { setUser(event.target.value) }} />
      <Input
        action={
          <IconButton
            icon={passwordShown ? "visibility_off" : "visibility"}
            label={passwordShown ? "Hide password" : "Show password"}
            size="compact"
            tooltip={false}
            variant="tertiary"
            onClick={() => {
              setPasswordShown((shown) => !shown)
            }}
          />
        }
        autoComplete="new-password"
        label="Password"
        name="password"
        placeholder={editing === null ? "" : "Unchanged"}
        spellCheck={false}
        type={passwordShown ? "text" : "password"}
        value={password}
        onChange={(event) => { setPassword(event.target.value) }}
      />
      <Textarea id={fieldId("note")} label="Note" name="note" rows={3} value={note} onChange={(event) => { setNote(event.target.value) }} />
      {error !== null ? (
        <Text className="vault-form-error" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
      ) : null}
      <div className="vault-form-actions">
        <Button label="Cancel" variant="tertiary" onClick={onCancel} />
        <Button disabled={!ready} label={busy ? "Saving…" : "Save"} loading={busy} type="submit" />
      </div>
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
    <Dialog open={open} size="sm" title={editing === null ? `New entry in ${placeLabel}` : `Edit ${editing.name}`} onOpenChange={onOpenChange}>
      {open ? (
        <EntryForm
          editing={editing}
          initialName={initialName}
          place={place}
          onCancel={() => {
            onOpenChange(false)
          }}
          onSaved={onSaved}
        />
      ) : null}
    </Dialog>
  )
}
