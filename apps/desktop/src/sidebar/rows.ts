import { avatarToIndicatorState, isBotActiveAvatarState, type AvatarState } from "@/bots/bot-avatar"
import type { Folder, ListedBot, ListedGroup } from "@/bots/ipc"
import { botKey } from "@/bots/store"
import { findPane } from "@/layout/tree"
import type { PlaceId, Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

import type { IndicatorState } from "./state-indicator"

export type Section = "pinned" | "folders" | "groups" | "waiting" | "working" | "done" | "idle"

export const SECTION_HEIGHT = 28

type SectionTitle = { id: Section; title: string }

const PINNED_SECTION: SectionTitle = { id: "pinned", title: "Pinned" }

const STATUS_SECTIONS: readonly SectionTitle[] = [
  { id: "waiting", title: "Waiting" },
  { id: "working", title: "Working" },
  { id: "done", title: "Done" },
  { id: "idle", title: "Idle" },
]

const SECTIONS: readonly SectionTitle[] = [PINNED_SECTION, ...STATUS_SECTIONS]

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
  guides: readonly boolean[]
  hasChildren: boolean
  collapsed: boolean
  workerKeys: readonly SessionKey[]
}

export type FolderEntry = {
  key: string
  place: PlaceId
  placeLabel: string
  folder: Folder
}

export type GroupEntry = {
  key: string
  place: PlaceId
  placeLabel: string
  listed: ListedGroup
  members: readonly BotEntry[]
  unseen: boolean
}

export type Organized = {
  folders: readonly FolderEntry[]
  groups: readonly GroupEntry[]
}

export type FolderSidebarRow = {
  kind: "folder"
  entry: FolderEntry
  rowKey: string
  collapsed: boolean
  count: number
  indicator: IndicatorState
  childRows: readonly string[]
}

export type GroupSidebarRow = {
  kind: "group"
  entry: GroupEntry
  rowKey: string
  guides: readonly boolean[]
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

export type SidebarRow = SectionRow | BotSidebarRow | SessionSidebarRow | FolderSidebarRow | GroupSidebarRow

const NOTHING_ORGANIZED: Organized = { folders: [], groups: [] }

export function botRowKey(entry: Pick<BotEntry, "key"> | string): string {
  return `bot:${typeof entry === "string" ? entry : entry.key}`
}

export function folderRowKey(place: PlaceId, folder: number): string {
  return `folder:${place}:${String(folder)}`
}

export function sidebarRowKey(row: SidebarRow): string {
  if (row.kind === "section") return row.section
  if (row.kind === "session") return row.entry.key
  return row.rowKey
}

export function groupIndicator(entry: GroupEntry): IndicatorState {
  if (entry.listed.replying.length > 0) return "working"
  return entry.unseen ? "unseen" : "idle"
}

function folderIndicator(states: readonly IndicatorState[]): IndicatorState {
  for (const state of ["working", "waiting", "unseen"] as const) {
    if (states.includes(state)) return state
  }
  return "idle"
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
  if (isBotActiveAvatarState(entry.avatarState)) return "working"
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
  roots: SessionEntry[]
  children: Map<SessionKey, SessionEntry[]>
  parentRow: Map<SessionKey, string | null>
}

function sessionTree(groups: SessionGroups): SessionTree {
  const unowned = new Set(groups.unowned.map((entry) => entry.key))
  const roots: SessionEntry[] = []
  const children = new Map<SessionKey, SessionEntry[]>()
  const parentRow = new Map<SessionKey, string | null>()
  for (const entry of groups.unowned) {
    const parent = entry.parentKey
    if (parent !== null && unowned.has(parent)) {
      const siblings = children.get(parent)
      if (siblings) siblings.push(entry)
      else children.set(parent, [entry])
      parentRow.set(entry.key, parent)
      continue
    }
    roots.push(entry)
    parentRow.set(entry.key, null)
  }
  for (const [owner, members] of groups.workers) {
    for (const entry of members) parentRow.set(entry.key, botRowKey(owner))
  }
  return { roots, children, parentRow }
}

export function sidebarRows(
  sessions: Iterable<SessionEntry>,
  pinned: ReadonlySet<SessionKey>,
  collapsed: ReadonlySet<string>,
  bots: readonly BotEntry[] = [],
  pinnedBots: readonly string[] = [],
  organized: Organized = NOTHING_ORGANIZED,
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
  const folders = new Map(
    organized.folders.map((folder) => [folderRowKey(folder.place, folder.folder.id), { folder, bots: [] as BotEntry[], groups: [] as GroupEntry[] }]),
  )
  const folderOf = (place: PlaceId, folder: number | null | undefined) =>
    folder == null ? undefined : folders.get(folderRowKey(place, folder))
  const rootGroups: GroupEntry[] = []
  for (const group of organized.groups) {
    const folder = folderOf(group.place, group.listed.group.folder)
    if (folder) folder.groups.push(group)
    else rootGroups.push(group)
  }
  const botsBySection = new Map<Section, BotEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const entry of bots) {
    if (pinnedBotSet.has(entry.key)) continue
    const folder = folderOf(entry.place, entry.listed.folder)
    if (folder) {
      folder.bots.push(entry)
      continue
    }
    const workers = (groups.workers.get(entry.key) ?? []).map((worker) => worker.session)
    botsBySection.get(botRollupSection(entry, workers))?.push(entry)
  }
  const agentsBySection = new Map<Section, SessionEntry[]>(SECTIONS.map((section) => [section.id, []]))
  for (const agent of tree.roots) {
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
  const addBot = (entry: BotEntry, guides: readonly boolean[] = []) => {
    const workers = groups.workers.get(entry.key) ?? []
    const rowKey = botRowKey(entry)
    const isCollapsed = collapsed.has(rowKey)
    rows.push({
      kind: "bot",
      entry,
      rowKey,
      guides,
      hasChildren: workers.length > 0,
      collapsed: isCollapsed,
      workerKeys: workers.map((worker) => worker.key),
    })
    if (isCollapsed) return
    workers.forEach((worker, index) => {
      addTree(worker, [...guides, index < workers.length - 1])
    })
  }
  const addGroup = (entry: GroupEntry, guides: readonly boolean[]) => {
    rows.push({ kind: "group", entry, rowKey: entry.key, guides })
  }

  const addSection = (section: SectionTitle, sectionBots: readonly BotEntry[]) => {
    const sectionAgents = agentsBySection.get(section.id) ?? []
    if (sectionBots.length === 0 && sectionAgents.length === 0) return
    rows.push({ kind: "section", section: section.id, title: section.title, count: sectionBots.length + sectionAgents.length })
    for (const entry of sectionBots) addBot(entry)
    for (const agent of sectionAgents) addTree(agent, [])
  }

  addSection(PINNED_SECTION, pinnedBotsInOrder)
  if (folders.size > 0) {
    rows.push({ kind: "section", section: "folders", title: "Folders", count: folders.size })
    for (const [rowKey, { folder, bots: folderBots, groups: folderGroups }] of folders) {
      const isCollapsed = collapsed.has(rowKey)
      const indicator = folderIndicator([
        ...folderBots.map((entry) => botRollupIndicator(entry, (groups.workers.get(entry.key) ?? []).map((worker) => worker.session))),
        ...folderGroups.map(groupIndicator),
      ])
      rows.push({
        kind: "folder",
        entry: folder,
        rowKey,
        collapsed: isCollapsed,
        count: folderBots.length + folderGroups.length,
        indicator,
        childRows: [...folderGroups.map((entry) => entry.key), ...folderBots.map(botRowKey)],
      })
      if (isCollapsed) continue
      const total = folderGroups.length + folderBots.length
      folderGroups.forEach((entry, index) => {
        addGroup(entry, [index < total - 1])
      })
      folderBots.forEach((entry, index) => {
        addBot(entry, [folderGroups.length + index < total - 1])
      })
    }
  }
  if (rootGroups.length > 0) {
    rows.push({ kind: "section", section: "groups", title: "Groups", count: rootGroups.length })
    for (const entry of rootGroups) addGroup(entry, [])
  }

  for (const section of STATUS_SECTIONS) addSection(section, botsBySection.get(section.id) ?? [])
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
  const { botRow } = options
  if (botRow != null) {
    if (shown.has(botRow)) return botRow
    return rows.find((row): row is FolderSidebarRow => row.kind === "folder" && row.childRows.includes(botRow))?.rowKey ?? null
  }
  const focused = agent && findPane(agent.layout, agent.focused)
  if (!focused) return null
  return visibleSessionRowKey(rows, sessions.values(), focused.session, options.bots)
}
