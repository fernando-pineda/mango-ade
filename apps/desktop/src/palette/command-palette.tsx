import { useMemo, useState } from "react"
import { CommandPalette as RiftCommandPalette, type CommandPaletteCommand, type CommandPaletteGroup } from "rift-ds"

import { newSessionIn } from "@/actions"
import { report } from "@/lib/report"
import { placesStore, type SessionEntry } from "@/state/places"
import { openSession, workspaceStore } from "@/state/workspace"

type Item =
  | { kind: "new-agent"; label: string }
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
  return item.kind === "session" ? item.entry.key : item.kind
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
  const sessions = placesStore.use((state) => state.sessions)
  const active = workspaceStore.use((workspace) => workspace.active)
  const [query, setQuery] = useState("")
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (!open) setQuery("")
  }

  const groups = useMemo(() => {
    const all: Item[] = [{ kind: "new-agent", label: "New agent…" }]
    const activeEntry = active === null ? undefined : sessions.get(active)
    if (activeEntry) all.push({ kind: "new-session", label: `New session in ${activeEntry.session.name}`, agentKey: activeEntry.key })
    for (const entry of sessions.values()) all.push({ kind: "session", label: entry.session.name, entry })
    const needle = query.trim().toLowerCase()

    const run = (item: Item) => {
      onOpenChange(false)
      if (item.kind === "new-agent") onNewAgent()
      else if (item.kind === "new-session") newSessionIn(item.agentKey).catch(report)
      else openSession(item.entry.agentKey, item.entry.key)
    }

    const command = (item: Item): CommandPaletteCommand => ({
      id: itemKey(item),
      label: item.label,
      description: item.kind === "session" ? `${item.entry.placeLabel} · ${item.entry.session.cwd}` : undefined,
      icon: item.kind === "session" ? "terminal" : "add",
      onSelect: () => {
        run(item)
      },
    })

    const shown = all.filter((item) => matches(item, needle))
    const result: CommandPaletteGroup[] = [
      { label: "Commands", commands: shown.filter((item) => item.kind !== "session").map(command) },
      { label: "Sessions", commands: shown.filter((item) => item.kind === "session").map(command) },
    ]
    return result
  }, [sessions, active, query, onOpenChange, onNewAgent])

  return (
    <RiftCommandPalette
      manualFiltering
      emptyMessage="Nothing matches."
      groups={groups}
      hotkey={false}
      open={open}
      placeholder="Jump to a session or run a command"
      onOpenChange={onOpenChange}
      onSearchChange={setQuery}
    />
  )
}
