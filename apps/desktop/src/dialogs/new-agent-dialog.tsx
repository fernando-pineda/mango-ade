import { Dialog } from "@base-ui/react/dialog"
import { useState } from "react"

import { newAgent } from "@/actions"
import { HaloButton } from "@/components/ui/halo-button"
import { HaloInput } from "@/components/ui/halo-input"
import { HaloSegmented } from "@/components/ui/halo-segmented"
import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function NewAgentForm({ onDone }: { onDone: () => void }) {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter((snapshot) => snapshot.status.kind === "connected")
  const [place, setPlace] = useState<PlaceId | undefined>(connected[0]?.place)
  const [name, setName] = useState("")
  const [cwd, setCwd] = useState("")
  const [line, setLine] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = place !== undefined && name.trim() !== "" && !busy

  const submit = async () => {
    if (place === undefined || !ready) return
    setBusy(true)
    setError(null)
    try {
      await newAgent(place, name.trim(), cwd.trim() === "" ? null : cwd.trim(), line)
      onDone()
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
        <HaloInput autoFocus name="name" placeholder="refactor-auth" value={name} onChange={(event) => { setName(event.target.value) }} />
      </FieldLabel>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] text-muted-foreground">Place</span>
        {places.length === 0 ? (
          <span className="text-muted-foreground">No place configured.</span>
        ) : (
          <HaloSegmented
            items={places.map((snapshot) => ({
              value: snapshot.place,
              label: snapshot.label,
              disabled: snapshot.status.kind !== "connected",
            }))}
            value={place ?? ""}
            onValueChange={(next) => {
              setPlace(places.find((snapshot) => snapshot.place === next)?.place)
            }}
          />
        )}
      </div>
      <FieldLabel label="Directory">
        <HaloInput name="cwd" placeholder="Home directory" value={cwd} onChange={(event) => { setCwd(event.target.value) }} />
      </FieldLabel>
      <FieldLabel label="Command">
        <HaloInput name="command" placeholder="Login shell" value={line} onChange={(event) => { setLine(event.target.value) }} />
      </FieldLabel>
      {error !== null ? <p className="text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close className="rounded-full px-4 text-muted-foreground hover:text-foreground">Cancel</Dialog.Close>
        <HaloButton disabled={!ready} isLoading={busy} loadingText="Starting…" type="submit">
          Start agent
        </HaloButton>
      </div>
    </form>
  )
}

export function NewAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-2xl">
          <Dialog.Title className="mb-4 text-[15px] font-medium">New agent</Dialog.Title>
          <NewAgentForm
            onDone={() => {
              onOpenChange(false)
            }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
