import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"

import { newSessionIn } from "@/actions"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { report } from "@/lib/report"
import { placesStore, type SessionEntry } from "@/state/places"
import { openSession, workspaceStore } from "@/state/workspace"

type Item =
  | { kind: "new-agent"; label: string }
  | { kind: "new-session"; label: string; agentKey: string }
  | { kind: "session"; label: string; entry: SessionEntry }

const ITEM_HEIGHT = 32

function matches(item: Item, query: string): boolean {
  if (query === "") return true
  const haystack =
    item.kind === "session"
      ? `${item.entry.session.name} ${item.entry.session.cwd} ${item.entry.placeLabel}`
      : item.label
  return haystack.toLowerCase().includes(query)
}

function itemKey(item: Item): string {
  return item.kind === "session" ? item.entry.key : item.kind
}

function PaletteList({ onClose, onNewAgent }: { onClose: () => void; onNewAgent: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const active = workspaceStore.use((workspace) => workspace.active)
  const [query, setQuery] = useState("")
  const scroller = useRef<HTMLDivElement>(null)

  const items = useMemo(() => {
    const all: Item[] = [{ kind: "new-agent", label: "New agent…" }]
    const activeEntry = active === null ? undefined : sessions.get(active)
    if (activeEntry) all.push({ kind: "new-session", label: `New session in ${activeEntry.session.name}`, agentKey: activeEntry.key })
    for (const entry of sessions.values()) all.push({ kind: "session", label: entry.session.name, entry })
    const needle = query.trim().toLowerCase()
    return all.filter((item) => matches(item, needle))
  }, [sessions, active, query])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ITEM_HEIGHT,
    overscan: 8,
  })

  const run = (item: Item | null) => {
    if (!item) return
    onClose()
    if (item.kind === "new-agent") onNewAgent()
    else if (item.kind === "new-session") newSessionIn(item.agentKey).catch(report)
    else openSession(item.entry.agentKey, item.entry.key)
  }

  return (
    <Combobox<Item>
      autoHighlight
      inline
      open
      virtualized
      filter={null}
      inputValue={query}
      isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
      itemToStringLabel={(item) => item.label}
      items={items}
      value={null}
      onInputValueChange={setQuery}
      onItemHighlighted={(item, details) => {
        if (item && details.reason === "keyboard") virtualizer.scrollToIndex(details.index)
      }}
      onValueChange={run}
    >
      <div className="flex flex-col gap-2">
        <ComboboxInput
          autoFocus
          aria-label="Search sessions"
          leadingSlot={<SearchIcon className="text-muted-foreground" size={14} />}
          placeholder="Jump to a session or run a command"
        />
        <ComboboxEmpty>Nothing matches.</ComboboxEmpty>
        <ComboboxList ref={scroller} className="max-h-80 p-0">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const item = items[virtual.index]
              if (!item) return null
              const Icon = item.kind === "session" ? TerminalIcon : PlusIcon
              return (
                <ComboboxItem
                  key={itemKey(item)}
                  className="absolute inset-x-0 top-0"
                  index={virtual.index}
                  style={{ height: virtual.size, transform: `translateY(${String(virtual.start)}px)` }}
                  value={item}
                >
                  <Icon className="shrink-0 text-muted-foreground" size={14} />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.kind === "session" ? (
                    <span className="truncate text-[11px] text-muted-foreground">
                      {item.entry.placeLabel} · {item.entry.session.cwd}
                    </span>
                  ) : null}
                </ComboboxItem>
              )
            })}
          </div>
        </ComboboxList>
      </div>
    </Combobox>
  )
}

export function CommandPalette({
  open,
  onOpenChange,
  onNewAgent,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onNewAgent: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-label="Command palette" className="top-[15%] w-[560px] translate-y-0 p-2">
        <PaletteList
          onClose={() => {
            onOpenChange(false)
          }}
          onNewAgent={onNewAgent}
        />
      </DialogContent>
    </Dialog>
  )
}
