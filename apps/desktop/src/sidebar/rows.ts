import type { AvatarState } from "open-bot-avatar"

import { avatarToIndicatorState } from "@/bots/bot-avatar"
import type { ListedBot } from "@/bots/ipc"
import { findPane } from "@/layout/tree"
import type { PlaceId, Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

import type { IndicatorState } from "./state-indicator"

export type Section = "pinned" | "waiting" | "working" | "done" | "idle"

export const SECTION_HEIGHT = 28

const SECTIONS: readonly { id: Section; title: string }[] = [
  { id: "pinned", title: "Pinned" },
  { id: "waiting", title: "Waiting" },
  { id: "working", title: "Working" },
  { id: "done", title: "Done" },
  { id: "idle", title: "Idle" },
]

export type SectionRow = { kind: "section"; section: Section; title: string; count: number }

export type SidebarRow =
  | SectionRow
  | {
      kind: "session"
      entry: SessionEntry
      depth: number
      guides: readonly boolean[]
      hasChildren: boolean
      collapsed: boolean
      mobileViewing: boolean
    }

export type BotEntry = {
  key: string
  place: PlaceId
  placeLabel: string
  listed: ListedBot
  avatarState: AvatarState
  unseen: boolean
}

export type BotSidebarRow =
  | SectionRow
  | {
      kind: "bot"
      entry: BotEntry
    }

export function botSectionOf(avatarState: AvatarState): Exclude<Section, "pinned"> {
  const indicator = avatarToIndicatorState(avatarState)
  return indicator === "unseen" ? "idle" : indicator
}

export function botIndicatorState(avatarState: AvatarState, unseen: boolean): IndicatorState {
  const base = avatarToIndicatorState(avatarState)
  if (base === "working" || base === "waiting") return base
  if (unseen) return "unseen"
  return base
}

export function pinnedBotEntries(bots: readonly BotEntry[], pinnedKeys: readonly string[]): BotEntry[] {
  const byKey = new Map(bots.map((entry) => [entry.key, entry]))
  const result: BotEntry[] = []
  for (const key of pinnedKeys) {
    const entry = byKey.get(key)
    if (!entry) continue
    result.push(entry)
    byKey.delete(key)
  }
  return result
}

export function botSidebarRows(bots: Iterable<BotEntry>, pinned: ReadonlySet<string> = new Set()): BotSidebarRow[] {
  const bySection = new Map<Section, BotEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const entry of bots) {
    if (pinned.has(entry.key)) continue
    bySection.get(botSectionOf(entry.avatarState))?.push(entry)
  }
  const rows: BotSidebarRow[] = []
  for (const section of SECTIONS) {
    const members = bySection.get(section.id) ?? []
    if (members.length === 0) continue
    rows.push({ kind: "section", section: section.id, title: section.title, count: members.length })
    for (const entry of members) rows.push({ kind: "bot", entry })
  }
  return rows
}

export function sectionOf(session: Session, pinned: boolean, hasWorkingDescendant = false): Section {
  if (pinned) return "pinned"
  const own = session.state ?? "idle"
  if (own === "waiting") return "waiting"
  if (hasWorkingDescendant) return "working"
  return own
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
  const hasWorkingDescendant = (key: SessionKey): boolean => {
    const nested = children.get(key)
    if (!nested) return false
    return nested.some((child) => child.session.state === "working" || hasWorkingDescendant(child.key))
  }
  const bySection = new Map<Section, SessionEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const agent of agents) {
    bySection.get(sectionOf(agent.session, pinned.has(agent.key), hasWorkingDescendant(agent.key)))?.push(agent)
  }
  const hasMobileDescendant = (key: SessionKey): boolean => {
    const nested = children.get(key)
    if (!nested) return false
    return nested.some((child) => child.session.mobileViewing || hasMobileDescendant(child.key))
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
      mobileViewing: entry.session.mobileViewing || (isCollapsed && hasMobileDescendant(entry.key)),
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
