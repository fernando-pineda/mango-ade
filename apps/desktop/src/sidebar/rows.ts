import type { AvatarState } from "open-bot-avatar"

import { avatarToIndicatorState, isBotActiveAvatarState } from "@/bots/bot-avatar"
import type { ListedBot } from "@/bots/ipc"
import { botKey } from "@/bots/store"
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

export type BotEntry = {
  key: string
  place: PlaceId
  placeLabel: string
  listed: ListedBot
  avatarState: AvatarState
  unseen: boolean
}

export type BotSidebarRow = {
  kind: "bot"
  entry: BotEntry
  rowKey: string
  hasChildren: boolean
  collapsed: boolean
  workerKeys: readonly SessionKey[]
}

export type SessionSidebarRow = {
  kind: "session"
  entry: SessionEntry
  depth: number
  guides: readonly boolean[]
  hasChildren: boolean
  collapsed: boolean
  mobileViewing: boolean
}

export type SidebarRow = SectionRow | BotSidebarRow | SessionSidebarRow

export function botRowKey(entry: Pick<BotEntry, "key"> | string): string {
  return `bot:${typeof entry === "string" ? entry : entry.key}`
}

export function sidebarRowKey(row: SidebarRow): string {
  if (row.kind === "section") return row.section
  if (row.kind === "bot") return row.rowKey
  return row.entry.key
}

export function botSectionOf(avatarState: AvatarState): Exclude<Section, "pinned"> {
  const indicator = avatarToIndicatorState(avatarState)
  return indicator === "unseen" ? "idle" : indicator
}

export function botRollupSection(
  entry: BotEntry,
  workers: readonly Session[],
): Exclude<Section, "pinned"> {
  let waiting = false
  for (const worker of workers) {
    if (worker.state === "working") return "working"
    if (worker.state === "waiting") waiting = true
  }
  if (entry.listed.replying || isBotActiveAvatarState(entry.avatarState)) return "working"
  if (waiting) return "waiting"
  return botSectionOf(entry.avatarState)
}

export function botRollupIndicator(entry: BotEntry, workers: readonly Session[]): IndicatorState {
  const section = botRollupSection(entry, workers)
  if (section === "working" || section === "waiting") return section
  if (entry.unseen) return "unseen"
  return section === "done" ? "done" : "idle"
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

export function sectionOf(session: Session, pinned: boolean, hasWorkingDescendant = false): Section {
  if (pinned) return "pinned"
  const own = session.state ?? "idle"
  if (own === "waiting") return "waiting"
  if (hasWorkingDescendant) return "working"
  return own
}

type SessionGroups = {
  all: SessionEntry[]
  unowned: SessionEntry[]
  workers: Map<string, SessionEntry[]>
  knownBots: Set<string>
}

function ownerKey(entry: SessionEntry): string | null {
  const owner = entry.session.ownerBot
  return owner === null ? null : botKey(entry.place, owner)
}

function groupSessions(
  sessions: Iterable<SessionEntry>,
  bots: readonly BotEntry[],
): SessionGroups {
  const all = [...sessions]
  const knownBots = new Set(bots.map((entry) => entry.key))
  const unowned: SessionEntry[] = []
  const workers = new Map<string, SessionEntry[]>()
  for (const entry of all) {
    const owner = ownerKey(entry)
    if (owner === null || !knownBots.has(owner)) {
      unowned.push(entry)
      continue
    }
    const members = workers.get(owner)
    if (members) members.push(entry)
    else workers.set(owner, [entry])
  }
  return { all, unowned, workers, knownBots }
}

type SessionTree = {
  roots: Map<string | null, SessionEntry[]>
  children: Map<SessionKey, SessionEntry[]>
  parentRow: Map<SessionKey, string | null>
}

function sessionTree(groups: SessionGroups): SessionTree {
  const byKey = new Map(groups.all.map((entry) => [entry.key, entry]))
  const group = new Map<SessionKey, string | null>()
  for (const entry of groups.unowned) group.set(entry.key, null)
  for (const [owner, members] of groups.workers) {
    for (const entry of members) group.set(entry.key, owner)
  }
  const roots = new Map<string | null, SessionEntry[]>()
  const children = new Map<SessionKey, SessionEntry[]>()
  const parentRow = new Map<SessionKey, string | null>()
  for (const entry of groups.all) {
    const owner = group.get(entry.key) ?? null
    const parent = entry.parentKey === null ? undefined : byKey.get(entry.parentKey)
    if (parent !== undefined && group.get(parent.key) === owner) {
      const siblings = children.get(parent.key)
      if (siblings) siblings.push(entry)
      else children.set(parent.key, [entry])
      parentRow.set(entry.key, parent.key)
      continue
    }
    const siblings = roots.get(owner)
    if (siblings) siblings.push(entry)
    else roots.set(owner, [entry])
    parentRow.set(entry.key, owner === null ? null : botRowKey(owner))
  }
  return { roots, children, parentRow }
}

export function sidebarRows(
  sessions: Iterable<SessionEntry>,
  pinned: ReadonlySet<SessionKey>,
  collapsed: ReadonlySet<string>,
  bots: readonly BotEntry[] = [],
  pinnedBots: readonly string[] = [],
): SidebarRow[] {
  const groups = groupSessions(sessions, bots)
  const tree = sessionTree(groups)
  const hasDescendant = (
    key: SessionKey,
    predicate: (session: Session) => boolean,
  ): boolean => {
    const nested = tree.children.get(key)
    if (!nested) return false
    return nested.some((child) => predicate(child.session) || hasDescendant(child.key, predicate))
  }
  const hasWorkingDescendant = (key: SessionKey): boolean =>
    hasDescendant(key, (session) => session.state === "working")
  const hasMobileDescendant = (key: SessionKey): boolean =>
    hasDescendant(key, (session) => session.mobileViewing)

  const pinnedBotSet = new Set(pinnedBots)
  const pinnedBotsInOrder = pinnedBotEntries(bots, pinnedBots)
  const botsBySection = new Map<Section, BotEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const entry of bots) {
    if (pinnedBotSet.has(entry.key)) continue
    const workers = (groups.workers.get(entry.key) ?? []).map((worker) => worker.session)
    botsBySection.get(botRollupSection(entry, workers))?.push(entry)
  }
  const agentsBySection = new Map<Section, SessionEntry[]>(SECTIONS.map((section) => [section.id, []]))
  const agents = tree.roots.get(null) ?? []
  for (const agent of agents) {
    agentsBySection
      .get(sectionOf(agent.session, pinned.has(agent.key), hasWorkingDescendant(agent.key)))
      ?.push(agent)
  }

  const rows: SidebarRow[] = []
  const addTree = (entry: SessionEntry, guides: readonly boolean[]) => {
    const nested = tree.children.get(entry.key) ?? []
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
  const addBot = (entry: BotEntry) => {
    const workers = groups.workers.get(entry.key) ?? []
    const rowKey = botRowKey(entry)
    const isCollapsed = collapsed.has(rowKey)
    rows.push({
      kind: "bot",
      entry,
      rowKey,
      hasChildren: workers.length > 0,
      collapsed: isCollapsed,
      workerKeys: workers.map((worker) => worker.key),
    })
    if (isCollapsed) return
    const roots = tree.roots.get(entry.key) ?? []
    roots.forEach((worker, index) => {
      addTree(worker, [index < roots.length - 1])
    })
  }

  for (const section of SECTIONS) {
    const sectionBots = section.id === "pinned" ? pinnedBotsInOrder : (botsBySection.get(section.id) ?? [])
    const sectionAgents = agentsBySection.get(section.id) ?? []
    if (sectionBots.length === 0 && sectionAgents.length === 0) continue
    rows.push({
      kind: "section",
      section: section.id,
      title: section.title,
      count: sectionBots.length + sectionAgents.length,
    })
    for (const entry of sectionBots) addBot(entry)
    for (const agent of sectionAgents) addTree(agent, [])
  }
  return rows
}

export function visibleSessionRowKey(
  rows: readonly SidebarRow[],
  sessions: Iterable<SessionEntry>,
  key: SessionKey,
  bots: readonly BotEntry[] = [],
): string | null {
  const shown = new Set(rows.map(sidebarRowKey))
  const tree = sessionTree(groupSessions(sessions, bots))
  const visited = new Set<string>()
  let current: string | null = key
  while (current !== null && !visited.has(current)) {
    if (shown.has(current)) return current
    visited.add(current)
    current = tree.parentRow.get(current) ?? null
  }
  return null
}

export function selectedRowKey(
  rows: readonly SidebarRow[],
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  agent: AgentLayout | undefined,
  options: { bots?: readonly BotEntry[]; botRow?: string | null } = {},
): string | null {
  const shown = new Set(rows.map(sidebarRowKey))
  if (options.botRow != null) return shown.has(options.botRow) ? options.botRow : null
  const focused = agent && findPane(agent.layout, agent.focused)
  if (!focused) return null
  return visibleSessionRowKey(rows, sessions.values(), focused.session, options.bots)
}
