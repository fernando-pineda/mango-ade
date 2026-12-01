import { useState } from "react"

import { EyeIcon } from "@/components/animate-ui/icons/eye"
import { EyeOffIcon } from "@/components/animate-ui/icons/eye-off"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Button } from "@/components/ui/button"
import { HaloInput, HaloTextarea } from "@/components/ui/halo-input"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { addVaultEntry, updateVaultEntry, type PlaceId, type VaultEntry } from "@/lib/ipc"

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function save(place: PlaceId, editing: VaultEntry | null, fields: VaultEntry, password: string): Promise<void> {
  if (editing === null) return addVaultEntry(place, { ...fields, password })
  return updateVaultEntry(place, editing.name, { ...fields, password: password === "" ? null : password })
}

function EntryForm({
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
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldLabel label="Name">
        <HaloInput autoFocus name="name" placeholder="github" value={name} onChange={(event) => { setName(event.target.value) }} />
      </FieldLabel>
      <FieldLabel label="User">
        <HaloInput autoComplete="off" name="user" placeholder="octocat" value={user} onChange={(event) => { setUser(event.target.value) }} />
      </FieldLabel>
      <FieldLabel label="Password">
        <HaloInput
          autoComplete="new-password"
          name="password"
          placeholder={editing === null ? "" : "Unchanged"}
          spellCheck={false}
          trailingSlot={
            <button
              aria-label={passwordShown ? "Hide password" : "Show password"}
              className="flex size-6 items-center justify-center rounded hover:text-foreground"
              type="button"
              onClick={() => {
                setPasswordShown((shown) => !shown)
              }}
            >
              {passwordShown ? <EyeOffIcon animateOnHover size={14} /> : <EyeIcon animateOnHover size={14} />}
            </button>
          }
          type={passwordShown ? "text" : "password"}
          value={password}
          onChange={(event) => { setPassword(event.target.value) }}
        />
      </FieldLabel>
      <FieldLabel label="Note">
        <HaloTextarea name="note" rows={3} value={note} onChange={(event) => { setNote(event.target.value) }} />
      </FieldLabel>
      {error !== null ? <p className="break-words text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Saving…" : "Save"}
        </Button>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[420px] p-5">
        <DialogTitle className="mb-4 text-[15px] font-medium">
          {editing === null ? `New entry in ${placeLabel}` : `Edit ${editing.name}`}
        </DialogTitle>
        <EntryForm editing={editing} initialName={initialName} place={place} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  )
}
