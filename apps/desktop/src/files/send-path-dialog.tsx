import { useMemo, useRef, useState } from "react"
import { Combobox, Dialog, Text } from "rift-ds"

import { sendPath, type PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import "./files.css"

function SessionPicker({
  place,
  path,
  inputRef,
  onDone,
}: {
  place: PlaceId
  path: string
  inputRef: React.RefObject<HTMLElement | null>
  onDone: () => void
}) {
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

  const send = (key: string | string[]) => {
    const entry = items.find((candidate) => candidate.key === key)
    if (!entry) return
    setError(null)
    sendPath(place, entry.session.id, path).then(onDone, (failure: unknown) => {
      setError(String(failure))
    })
  }

  return (
    <div className="files-send-picker">
      <Text tier="caption" title={path} tone="neutral" truncate>
        {path}
      </Text>
      <Combobox
        ref={(node) => {
          inputRef.current = node?.querySelector("input") ?? null
        }}
        manualFiltering
        aria-label="Search sessions"
        emptyMessage="No session matches."
        options={items.map((entry) => ({
          value: entry.key,
          label: entry.session.name,
          description: entry.session.cwd,
          icon: "terminal",
        }))}
        placeholder="Choose a session"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.defaultPrevented || items[0] === undefined) return
          event.preventDefault()
          send(items[0].key)
        }}
        onSearchChange={setQuery}
        onValueChange={send}
      />
      {error !== null ? (
        <Text className="files-send-error" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
      ) : null}
    </div>
  )
}

export function SendPathDialog({ place, path, onClose }: { place: PlaceId; path: string | null; onClose: () => void }) {
  const inputRef = useRef<HTMLElement>(null)
  return (
    <Dialog
      initialFocus={inputRef}
      open={path !== null}
      size="md"
      title="Send path to an agent"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {path !== null ? <SessionPicker inputRef={inputRef} path={path} place={place} onDone={onClose} /> : null}
    </Dialog>
  )
}
