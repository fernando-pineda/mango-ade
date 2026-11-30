import { useMemo, useState } from "react"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { VirtualPicker } from "@/components/virtual-picker"
import { sendPath, type PlaceId } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

function SessionPicker({ place, path, onDone }: { place: PlaceId; path: string; onDone: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const [query, setQuery] = useState("")
  const [error, setError] = useState<string | null>(null)

  const items = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...sessions.values()].filter(
      (entry) =>
        entry.place === place && `${entry.session.name} ${entry.session.cwd}`.toLowerCase().includes(needle),
    )
  }, [sessions, place, query])

  const send = (entry: SessionEntry | null) => {
    if (!entry) return
    setError(null)
    sendPath(place, entry.session.id, path).then(onDone, (failure: unknown) => {
      setError(String(failure))
    })
  }

  return (
    <VirtualPicker
      after={
        error !== null ? (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        ) : null
      }
      before={
        <p className="truncate text-[12px] text-muted-foreground" title={path}>
          {path}
        </p>
      }
      empty="No session matches."
      itemKey={(entry) => entry.key}
      itemLabel={(entry) => entry.session.name}
      items={items}
      label="Search sessions"
      placeholder="Choose a session"
      query={query}
      onPick={send}
      onQueryChange={setQuery}
    >
      {(entry) => (
        <>
          <TerminalIcon className="shrink-0 text-muted-foreground" size={14} />
          <span className="min-w-0 flex-1 truncate">{entry.session.name}</span>
          <span className="truncate text-[11px] text-muted-foreground">{entry.session.cwd}</span>
        </>
      )}
    </VirtualPicker>
  )
}

export function SendPathDialog({ place, path, onClose }: { place: PlaceId; path: string | null; onClose: () => void }) {
  return (
    <Dialog
      open={path !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="w-[480px] p-4">
        <DialogTitle className="mb-3 text-[15px] font-medium">Send path to an agent</DialogTitle>
        {path !== null ? <SessionPicker place={place} path={path} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  )
}
