import { findPane } from "@/layout/tree"
import type { Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

export type Section = "pinned" | "working" | "done" | "idle"

const SECTIONS: readonly { id: Section; title: string }[] = [
  { id: "pinned", title: "Pinned" },
  { id: "working", title: "Working" },
  { id: "done", title: "Done" },
  { id: "idle", title: "Idle" },
]

export type SidebarRow =
  | { kind: "section"; section: Section; title: string; count: number }
  | {
      kind: "session"
      entry: SessionEntry
      depth: number
      guides: readonly boolean[]
      hasChildren: boolean
      collapsed: boolean
    }

export function sectionOf(session: Session, pinned: boolean): Section {
  if (pinned) return "pinned"
  if (session.state === "done" || session.state === "waiting") return "done"
  if (session.state === "working") return "working"
  return "idle"
}

export function sidebarRows(
  sessions: Iterable<SessionEntry>,
  pinned: ReadonlySet<SessionKey>,
  collapsed: ReadonlySet<SessionKey>,
): SidebarRow[] {
  const children = new Map<SessionKey, SessionEntry[]>()
  const agents: SessionEntry[] = []
  for (const entry of sessions) {
    if (entry.parentKey === null) {
      agents.push(entry)
      continue
    }
    const siblings = children.get(entry.parentKey)
    if (siblings) siblings.push(entry)
    else children.set(entry.parentKey, [entry])
  }
  const bySection = new Map<Section, SessionEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const agent of agents) {
    bySection.get(sectionOf(agent.session, pinned.has(agent.key)))?.push(agent)
  }
  const rows: SidebarRow[] = []
  const addTree = (entry: SessionEntry, guides: readonly boolean[]) => {
    const nested = children.get(entry.key) ?? []
    const isCollapsed = collapsed.has(entry.key)
    rows.push({
      kind: "session",
      entry,
      depth: guides.length,
      guides,
      hasChildren: nested.length > 0,
      collapsed: isCollapsed,
    })
    if (isCollapsed) return
    nested.forEach((child, index) => {
      addTree(child, [...guides, index < nested.length - 1])
    })
  }
  for (const section of SECTIONS) {
    const members = bySection.get(section.id) ?? []
    if (members.length === 0) continue
    rows.push({ kind: "section", section: section.id, title: section.title, count: members.length })
    for (const agent of members) addTree(agent, [])
  }
  return rows
}

export function selectedRowKey(
  rows: readonly SidebarRow[],
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  agent: AgentLayout | undefined,
): SessionKey | null {
  const focused = agent && findPane(agent.layout, agent.focused)
  const shown = new Set(rows.flatMap((row) => (row.kind === "session" ? [row.entry.key] : [])))
  let entry = focused && sessions.get(focused.session)
  while (entry) {
    if (shown.has(entry.key)) return entry.key
    entry = entry.parentKey === null ? undefined : sessions.get(entry.parentKey)
  }
  return null
}
