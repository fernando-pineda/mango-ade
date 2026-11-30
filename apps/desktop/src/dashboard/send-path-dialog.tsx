import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"

import { SearchIcon } from "@/components/animate-ui/icons/search"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { sendPath } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

const ITEM_HEIGHT = 32

function SessionPicker({ path, onDone }: { path: string; onDone: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const [query, setQuery] = useState("")
  const [error, setError] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const items = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...sessions.values()].filter(
      (entry) =>
        entry.place === "host" && `${entry.session.name} ${entry.session.cwd}`.toLowerCase().includes(needle),
    )
  }, [sessions, query])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ITEM_HEIGHT,
    overscan: 8,
  })

  const send = (entry: SessionEntry | null) => {
    if (!entry) return
    setError(null)
    sendPath(entry.session.id, path).then(onDone, (failure: unknown) => {
      setError(String(failure))
    })
  }

  return (
    <Combobox<SessionEntry>
      autoHighlight
      inline
      open
      virtualized
      filter={null}
      inputValue={query}
      isItemEqualToValue={(a, b) => a.key === b.key}
      itemToStringLabel={(entry) => entry.session.name}
      items={items}
      value={null}
      onInputValueChange={setQuery}
      onItemHighlighted={(entry, details) => {
        if (entry && details.reason === "keyboard") virtualizer.scrollToIndex(details.index)
      }}
      onValueChange={send}
    >
      <div className="flex flex-col gap-2">
        <p className="truncate text-[12px] text-muted-foreground" title={path}>
          {path}
        </p>
        <ComboboxInput
          autoFocus
          aria-label="Search Host sessions"
          leadingSlot={<SearchIcon className="text-muted-foreground" size={14} />}
          placeholder="Choose a Host session"
        />
        <ComboboxEmpty>No Host session matches.</ComboboxEmpty>
        <ComboboxList ref={scroller} className="max-h-72 p-0">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const entry = items[virtual.index]
              if (!entry) return null
              return (
                <ComboboxItem
                  key={entry.key}
                  className="absolute inset-x-0 top-0"
                  index={virtual.index}
                  style={{ height: virtual.size, transform: `translateY(${String(virtual.start)}px)` }}
                  value={entry}
                >
                  <TerminalIcon className="shrink-0 text-muted-foreground" size={14} />
                  <span className="min-w-0 flex-1 truncate">{entry.session.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">{entry.session.cwd}</span>
                </ComboboxItem>
              )
            })}
          </div>
        </ComboboxList>
        {error !== null ? (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Combobox>
  )
}

export function SendPathDialog({ path, onClose }: { path: string | null; onClose: () => void }) {
  return (
    <Dialog
      open={path !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="w-[480px] p-4">
        <DialogTitle className="mb-3 text-[15px] font-medium">Send path to an agent</DialogTitle>
        {path !== null ? <SessionPicker path={path} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  )
}
