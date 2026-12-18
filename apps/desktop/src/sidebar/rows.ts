import { avatarToIndicatorState, isBotActiveAvatarState, type AvatarState } from "@/bots/bot-avatar"
import type { Folder, ListedBot, ListedGroup } from "@/bots/ipc"
import { botKey } from "@/bots/store"
import { findPane } from "@/layout/tree"
import type { PlaceId, Session } from "@/lib/ipc"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

import type { IndicatorState } from "./state-indicator"

export type Section = "pinned"

export type BotRollup = "waiting" | "working" | "done" | "idle"

export const SECTION_HEIGHT = 28

export type SectionRow = { kind: "section"; section: Section; title: string; count: number }

export type BotEntry = {
  key: string
  place: PlaceId
  placeLabel: string
  listed: ListedBot
  avatarState: AvatarState
  unseen: boolean
}

export const PINNED = "pinned"

export const ROOT = "root"

export type BotSidebarRow = {
  kind: "bot"
  entry: BotEntry
  rowKey: string
  container: string
  guides: readonly boolean[]
  hasChildren: boolean
  collapsed: boolean
  workerKeys: readonly SessionKey[]
}

export type PlacedFolder = {
  place: PlaceId
  placeLabel: string
  folder: Folder
}

export type FolderEntry = {
  key: string
  name: string
  folders: readonly PlacedFolder[]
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
  folders: readonly PlacedFolder[]
  groups: readonly GroupEntry[]
}

export type SidebarLayout = {
  order?: readonly string[]
  placement?: ReadonlyMap<string, string | null>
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
  container: string
  guides: readonly boolean[]
}

export type SessionSidebarRow = {
  kind: "session"
  entry: SessionEntry
  pinned: boolean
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

export function folderRowKey(name: string): string {
  return `folder:${name.trim().toLocaleLowerCase()}`
}

export function folderPlaceLabel(entry: FolderEntry): string {
  return [...new Set(entry.folders.map((placed) => placed.placeLabel))].join(" · ")
}

function ranked<T>(items: readonly T[], keyOf: (item: T) => string, rank: ReadonlyMap<string, number>): T[] {
  return items
    .map((item, index) => ({ item, index, rank: rank.get(keyOf(item)) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank))
    .map(({ item }) => item)
}

type Item = { kind: "bot"; entry: BotEntry; rowKey: string } | { kind: "group"; entry: GroupEntry; rowKey: string }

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

export function botSectionOf(avatarState: AvatarState): BotRollup {
  const indicator = avatarToIndicatorState(avatarState)
  return indicator === "unseen" ? "idle" : indicator
}

export function botRollupSection(entry: BotEntry, workers: readonly Session[]): BotRollup {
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
  layout: SidebarLayout = {},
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
  const hasMobileDescendant = (key: SessionKey): boolean =>
    hasDescendant(key, (session) => session.mobileViewing)

  const pinnedBotSet = new Set(pinnedBots)
  const pinnedBotsInOrder = pinnedBotEntries(bots, pinnedBots)
  const rank = new Map((layout.order ?? []).map((key, index) => [key, index]))
  const folders = new Map<string, { entry: { key: string; name: string; folders: PlacedFolder[] }; items: Item[] }>()
  const folderKeyOf = new Map<string, string>()
  for (const placed of organized.folders) {
    const key = folderRowKey(placed.folder.name)
    folderKeyOf.set(`${placed.place}:${String(placed.folder.id)}`, key)
    const known = folders.get(key)
    if (known) known.entry.folders.push(placed)
    else folders.set(key, { entry: { key, name: placed.folder.name, folders: [placed] }, items: [] })
  }
  const containerOf = (rowKey: string, place: PlaceId, folder: number | null | undefined): string => {
    const placed = layout.placement?.has(rowKey) ? layout.placement.get(rowKey) : folder == null ? null : folderKeyOf.get(`${place}:${String(folder)}`)
    return placed != null && folders.has(placed) ? placed : ROOT
  }
  const rootItems: Item[] = []
  const place = (item: Item, folder: number | null | undefined) => {
    const container = containerOf(item.rowKey, item.entry.place, folder)
    if (container === ROOT) rootItems.push(item)
    else folders.get(container)?.items.push(item)
  }
  for (const group of organized.groups) place({ kind: "group", entry: group, rowKey: group.key }, group.listed.group.folder)
  for (const entry of bots) {
    if (pinnedBotSet.has(entry.key)) continue
    place({ kind: "bot", entry, rowKey: botRowKey(entry) }, entry.listed.folder)
  }
  const pinnedSessions = tree.roots.filter((agent) => pinned.has(agent.key))
  const rootSessions = tree.roots.filter((agent) => !pinned.has(agent.key))

  const rows: SidebarRow[] = []
  const addTree = (entry: SessionEntry, guides: readonly boolean[], inPinned = false) => {
    const nested = tree.children.get(entry.key) ?? []
    const isCollapsed = collapsed.has(entry.key)
    rows.push({
      kind: "session",
      entry,
      pinned: inPinned,
      depth: guides.length,
      guides,
      hasChildren: nested.length > 0,
      collapsed: isCollapsed,
      mobileViewing: entry.session.mobileViewing || (isCollapsed && hasMobileDescendant(entry.key)),
    })
    if (isCollapsed) return
    nested.forEach((child, index) => {
      addTree(child, [...guides, index < nested.length - 1], inPinned)
    })
  }
  const addBot = (entry: BotEntry, container: string, guides: readonly boolean[] = []) => {
    const workers = groups.workers.get(entry.key) ?? []
    const rowKey = botRowKey(entry)
    const isCollapsed = collapsed.has(rowKey)
    rows.push({
      kind: "bot",
      entry,
      rowKey,
      container,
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
  const addItem = (item: Item, container: string, guides: readonly boolean[]) => {
    if (item.kind === "bot") addBot(item.entry, container, guides)
    else rows.push({ kind: "group", entry: item.entry, rowKey: item.rowKey, container, guides })
  }

  if (pinnedBotsInOrder.length + pinnedSessions.length > 0) {
    rows.push({
      kind: "section",
      section: "pinned",
      title: "Pinned",
      count: pinnedBotsInOrder.length + pinnedSessions.length,
    })
    for (const entry of pinnedBotsInOrder) addBot(entry, PINNED)
    for (const agent of pinnedSessions) addTree(agent, [], true)
  }
  for (const { entry: folder, items: unordered } of ranked([...folders.values()], (folder) => folder.entry.key, rank)) {
    const rowKey = folder.key
    const items = ranked(unordered, (item) => item.rowKey, rank)
    const isCollapsed = collapsed.has(rowKey)
    const indicator = folderIndicator(
      items.map((item) =>
        item.kind === "group" ? groupIndicator(item.entry) : botRollupIndicator(item.entry, (groups.workers.get(item.entry.key) ?? []).map((worker) => worker.session)),
      ),
    )
    rows.push({ kind: "folder", entry: folder, rowKey, collapsed: isCollapsed, count: items.length, indicator, childRows: items.map((item) => item.rowKey) })
    if (isCollapsed) continue
    items.forEach((item, index) => {
      addItem(item, rowKey, [index < items.length - 1])
    })
  }
  for (const item of ranked(rootItems, (candidate) => candidate.rowKey, rank)) addItem(item, ROOT, [])
  for (const agent of rootSessions) addTree(agent, [])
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
