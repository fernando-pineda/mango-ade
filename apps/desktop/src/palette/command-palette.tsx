import { useMemo, useState } from "react"

import { newSessionIn } from "@/actions"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { VirtualPicker } from "@/components/virtual-picker"
import { report } from "@/lib/report"
import { newSessionStore, type SessionKind } from "@/state/new-session"
import { placesStore, type SessionEntry } from "@/state/places"
import { openSession, workspaceStore } from "@/state/workspace"

type Item =
  | { kind: "new-agent"; label: string; session: SessionKind }
  | { kind: "new-session"; label: string; agentKey: string }
  | { kind: "session"; label: string; entry: SessionEntry }

function matches(item: Item, query: string): boolean {
  if (query === "") return true
  const haystack =
    item.kind === "session"
      ? `${item.entry.session.name} ${item.entry.session.cwd} ${item.entry.placeLabel}`
      : item.label
  return haystack.toLowerCase().includes(query)
}

function itemKey(item: Item): string {
  return item.kind === "session" ? item.entry.key : item.kind === "new-agent" ? `${item.kind}:${item.session}` : item.kind
}

function PaletteList({ onClose }: { onClose: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const active = workspaceStore.use((workspace) => workspace.active)
  const [query, setQuery] = useState("")

  const items = useMemo(() => {
    const all: Item[] = [
      { kind: "new-agent", label: "New agent…", session: "agent" },
      { kind: "new-agent", label: "New terminal…", session: "terminal" },
    ]
    const activeEntry = active === null ? undefined : sessions.get(active)
    if (activeEntry) all.push({ kind: "new-session", label: `New session in ${activeEntry.session.name}`, agentKey: activeEntry.key })
    for (const entry of sessions.values()) all.push({ kind: "session", label: entry.session.name, entry })
    const needle = query.trim().toLowerCase()
    return all.filter((item) => matches(item, needle))
  }, [sessions, active, query])

  const run = (item: Item | null) => {
    if (!item) return
    onClose()
    if (item.kind === "new-agent") newSessionStore.set(item.session)
    else if (item.kind === "new-session") newSessionIn(item.agentKey).catch(report)
    else openSession(item.entry.agentKey, item.entry.key)
  }

  return (
    <VirtualPicker
      empty="Nothing matches."
      itemKey={itemKey}
      itemLabel={(item) => item.label}
      items={items}
      label="Search sessions"
      placeholder="Jump to a session or run a command"
      query={query}
      onPick={run}
      onQueryChange={setQuery}
    >
      {(item) => {
        const Icon = item.kind === "session" ? TerminalIcon : PlusIcon
        return (
          <>
            <Icon className="shrink-0 text-muted-foreground" size={14} />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.kind === "session" ? (
              <span className="truncate text-[11px] text-muted-foreground">
                {item.entry.placeLabel} · {item.entry.session.cwd}
              </span>
            ) : null}
          </>
        )
      }}
    </VirtualPicker>
  )
}

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-label="Command palette" className="top-[15%] w-[560px] translate-y-0 p-2">
        <PaletteList
          onClose={() => {
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
