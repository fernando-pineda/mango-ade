import type { Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"

export type Section = "pinned" | "working" | "done" | "idle"

export const SECTIONS: readonly { id: Section; title: string }[] = [
  { id: "pinned", title: "Pinned" },
  { id: "working", title: "Working" },
  { id: "done", title: "Done" },
  { id: "idle", title: "Idle" },
]

export const ACTIVITY_WINDOW_MS = 10_000

export type SidebarRow =
  | { kind: "section"; section: Section; title: string; count: number }
  | { kind: "session"; entry: SessionEntry; depth: number; hasChildren: boolean; collapsed: boolean }

export function sectionOf(session: Session, pinned: boolean, now: number): Section {
  if (pinned) return "pinned"
  if (session.state === "done" || session.state === "waiting") return "done"
  if (session.state === "working") return "working"
  return now - session.lastActivityMs < ACTIVITY_WINDOW_MS ? "working" : "idle"
}

export function sidebarRows(
  sessions: Iterable<SessionEntry>,
  pinned: ReadonlySet<SessionKey>,
  collapsed: ReadonlySet<SessionKey>,
  now: number,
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
    bySection.get(sectionOf(agent.session, pinned.has(agent.key), now))?.push(agent)
  }
  const rows: SidebarRow[] = []
  const addTree = (entry: SessionEntry, depth: number) => {
    const nested = children.get(entry.key) ?? []
    const isCollapsed = collapsed.has(entry.key)
    rows.push({ kind: "session", entry, depth, hasChildren: nested.length > 0, collapsed: isCollapsed })
    if (isCollapsed) return
    for (const child of nested) addTree(child, depth + 1)
  }
  for (const section of SECTIONS) {
    const members = bySection.get(section.id) ?? []
    if (members.length === 0) continue
    rows.push({ kind: "section", section: section.id, title: section.title, count: members.length })
    for (const agent of members) addTree(agent, 0)
  }
  return rows
}
