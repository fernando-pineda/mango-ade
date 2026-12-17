import { RiAddLine, RiCursorLine, RiTerminalBoxLine } from "@remixicon/react"
import { useMemo, useState } from "react"

import { newSessionIn } from "@/actions"
import { Modal } from "@/components/base/modal/modal"
import { VirtualPicker } from "@/components/virtual-picker"
import { report } from "@/lib/report"
import { IS_MOBILE } from "@/lib/platform"
import { LIVE_SHORTCUT } from "@/shortcuts"
import { newTerminalStore } from "@/state/new-session"
import { placesStore, type SessionEntry } from "@/state/places"
import { toggleLive } from "@/live-control/store"
import { openSession, workspaceStore } from "@/state/workspace"

type Item =
  | { kind: "new-terminal"; label: string }
  | { kind: "live-control"; label: string }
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

function PaletteList({ onClose }: { onClose: () => void }) {
  const sessions = placesStore.use((state) => state.sessions)
  const active = workspaceStore.use((workspace) => workspace.active)
  const [query, setQuery] = useState("")

  const items = useMemo(() => {
    const all: Item[] = [{ kind: "new-terminal", label: "New terminal…" }]
    if (!IS_MOBILE) all.push({ kind: "live-control", label: `Turn Live Control on or off (${LIVE_SHORTCUT})` })
    const activeEntry = active === null ? undefined : sessions.get(active)
    if (activeEntry) all.push({ kind: "new-session", label: `New session in ${activeEntry.session.name}`, agentKey: activeEntry.key })
    for (const entry of sessions.values()) all.push({ kind: "session", label: entry.session.name, entry })
    const needle = query.trim().toLowerCase()
    return all.filter((item) => matches(item, needle))
  }, [sessions, active, query])

  const run = (item: Item | null) => {
    if (!item) return
    onClose()
    if (item.kind === "new-terminal") newTerminalStore.set(true)
    else if (item.kind === "live-control") void toggleLive()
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
        const Icon = item.kind === "session" ? RiTerminalBoxLine : item.kind === "live-control" ? RiCursorLine : RiAddLine
        return (
          <>
            <Icon className="shrink-0 text-text-secondary" size={14} />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.kind === "session" ? (
              <span className="truncate text-caption-1-regular text-text-tertiary">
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
    <Modal align="top" aria-label="Command palette" className="px-2 py-2" isOpen={open} size="lg" onOpenChange={onOpenChange}>
      <PaletteList
        onClose={() => {
          onOpenChange(false)
        }}
      />
    </Modal>
  )
}
