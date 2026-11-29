import { Dialog } from "@base-ui/react/dialog"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"

import { newSessionIn } from "@/actions"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { HaloInput } from "@/components/ui/halo-input"
import { cn } from "@/lib/utils"
import { placesStore, type SessionEntry } from "@/state/places"
import { openSession, workspaceStore } from "@/state/workspace"

type Item =
  | { kind: "new-agent"; label: string }
  | { kind: "new-session"; label: string; agentKey: string }
  | { kind: "session"; label: string; entry: SessionEntry }

const ITEM_HEIGHT = 32

function report(error: unknown) {
  console.error(error)
}

function matches(item: Item, query: string): boolean {
  if (query === "") return true
  const haystack =
    item.kind === "session"
      ? `${item.entry.session.name} ${item.entry.session.cwd} ${item.entry.placeLabel}`
      : item.label
  return haystack.toLowerCase().includes(query)
}

function PaletteList({ onClose, onNewAgent }: { onClose: () => void; onNewAgent: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const active = workspaceStore.use((workspace) => workspace.active)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState(0)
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

  const run = (item: Item | undefined) => {
    if (!item) return
    onClose()
    if (item.kind === "new-agent") onNewAgent()
    else if (item.kind === "new-session") newSessionIn(item.agentKey).catch(report)
    else openSession(item.entry.agentKey, item.entry.key)
  }

  const move = (delta: number) => {
    if (items.length === 0) return
    const next = (selected + delta + items.length) % items.length
    setSelected(next)
    virtualizer.scrollToIndex(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <HaloInput
        autoFocus
        aria-label="Search sessions"
        leadingSlot={<SearchIcon className="text-muted-foreground" size={14} />}
        placeholder="Jump to a session or run a command"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setSelected(0)
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault()
            move(1)
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            move(-1)
          } else if (event.key === "Enter") {
            event.preventDefault()
            run(items[selected])
          }
        }}
      />
      <div ref={scroller} className="max-h-80 overflow-y-auto" role="listbox">
        {items.length === 0 ? <p className="px-2 py-3 text-muted-foreground">Nothing matches.</p> : null}
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const item = items[virtual.index]
            if (!item) return null
            const Icon = item.kind === "session" ? TerminalIcon : PlusIcon
            return (
              <div
                key={item.kind === "session" ? item.entry.key : item.kind}
                aria-selected={virtual.index === selected}
                className={cn(
                  "absolute inset-x-0 flex cursor-default items-center gap-2 rounded-md px-2",
                  virtual.index === selected && "bg-accent",
                )}
                role="option"
                style={{ top: virtual.start, height: virtual.size }}
                onClick={() => {
                  run(item)
                }}
                onPointerMove={() => {
                  setSelected(virtual.index)
                }}
              >
                <Icon className="shrink-0 text-muted-foreground" size={14} />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.kind === "session" ? (
                  <span className="truncate text-[11px] text-muted-foreground">
                    {item.entry.placeLabel} · {item.entry.session.cwd}
                  </span>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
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
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Popup
          aria-label="Command palette"
          className="fixed top-[15%] left-1/2 z-50 w-[560px] -translate-x-1/2 rounded-xl border bg-popover p-2 text-popover-foreground shadow-2xl"
        >
          <PaletteList
            onClose={() => {
              onOpenChange(false)
            }}
            onNewAgent={onNewAgent}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
