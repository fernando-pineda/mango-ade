import { useState } from "react"

import { newAgent } from "@/actions"
import { HaloButton } from "@/components/ui/halo-button"
import { HaloInput } from "@/components/ui/halo-input"
import { HaloSegmented } from "@/components/ui/halo-segmented"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { DirectoryField, usePlaceHome } from "./directory-field"
import { expandHome } from "./directory-path"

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
  const home = usePlaceHome(place)
  const ready = place !== undefined && name.trim() !== "" && !busy

  const submit = async () => {
    if (place === undefined || !ready) return
    const typed = cwd.trim()
    if (home === null && (typed === "~" || typed.startsWith("~/"))) {
      setError("The home directory of this place is not known yet. Enter a full path.")
      return
    }
    setBusy(true)
    setError(null)
    const dir = expandHome(typed, home)
    try {
      await newAgent(place, name.trim(), dir === "" ? null : dir, line)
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
              setCwd("")
            }}
          />
        )}
      </div>
      <FieldLabel label="Directory">
        {place === undefined ? (
          <HaloInput disabled name="cwd" placeholder="Home directory" />
        ) : (
          <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
        )}
      </FieldLabel>
      <FieldLabel label="Command">
        <HaloInput name="command" placeholder="Login shell" value={line} onChange={(event) => { setLine(event.target.value) }} />
      </FieldLabel>
      {error !== null ? <p className="text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <HaloButton disabled={!ready} isLoading={busy} loadingText="Starting…" type="submit">
          Start agent
        </HaloButton>
      </div>
    </form>
  )
}

export function NewAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[420px] p-5">
        <DialogTitle className="mb-4 text-[15px] font-medium">New agent</DialogTitle>
        <NewAgentForm
          onDone={() => {
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
