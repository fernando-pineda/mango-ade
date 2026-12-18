import { viewStore } from "@/state/view"
import * as v from "valibot"

import {
  findPane,
  neighbor,
  paneShowing,
  panes,
  prune,
  remove,
  replace,
  resize,
  single,
  split,
  type Direction,
  type Layout,
} from "@/layout/tree"
import {
  nextBrowserTab,
  pruneTabs,
  sameTabs,
  savedTabsSchema,
  selectedTab,
  tabId,
  tabsOf,
  TERMINALS,
  withoutTab,
  withTab,
  type AgentTabs,
  type Tab,
} from "@/layout/tabs"
import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"
import type { PlaceId } from "@/lib/ipc"
import { hasDisplay, type SessionKey } from "@/state/places"

export type AgentLayout = { layout: Layout; focused: string; zoomed: string | null }

type Workspace = {
  pinned: readonly SessionKey[]
  pinnedBots: readonly string[]
  sidebarOrder: readonly string[]
  collapsed: readonly SessionKey[]
  seen: Readonly<Record<SessionKey, number>>
  layouts: Readonly<Record<SessionKey, AgentLayout>>
  tabs: Readonly<Record<SessionKey, AgentTabs>>
  active: SessionKey | null
}

const STORAGE_KEY = "mango.workspace.v1"

const layoutSchema: v.GenericSchema<Layout> = v.variant("kind", [
  v.object({ kind: v.literal("pane"), id: v.string(), session: v.string() }),
  v.object({
    kind: v.literal("split"),
    id: v.string(),
    axis: v.picklist(["row", "column"]),
    ratio: v.number(),
    first: v.lazy(() => layoutSchema),
    second: v.lazy(() => layoutSchema),
  }),
])

const workspaceSchema = v.object({
  pinned: v.array(v.string()),
  pinnedBots: v.optional(v.array(v.string()), []),
  sidebarOrder: v.optional(v.array(v.string()), []),
  collapsed: v.array(v.string()),
  seen: v.record(v.string(), v.number()),
  layouts: v.record(
    v.string(),
    v.object({ layout: layoutSchema, focused: v.string(), zoomed: v.nullable(v.string()) }),
  ),
  tabs: savedTabsSchema,
  active: v.nullable(v.string()),
})

const EMPTY: Workspace = { pinned: [], pinnedBots: [], sidebarOrder: [], collapsed: [], seen: {}, layouts: {}, tabs: {}, active: null }

export const workspaceStore = createStore<Workspace>(loadStored(STORAGE_KEY, workspaceSchema, EMPTY), (next) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
})

function current(): Workspace {
  return workspaceStore.get()
}

function toggled(list: readonly SessionKey[], key: SessionKey): SessionKey[] {
  return list.includes(key) ? list.filter((item) => item !== key) : [...list, key]
}

function withActive(change: (agent: AgentLayout) => AgentLayout | null) {
  const active = current().active
  if (active === null) return
  const agent = current().layouts[active]
  if (!agent) return
  const next = change(agent)
  if (next === null || next === agent) return
  workspaceStore.set({ ...current(), layouts: { ...current().layouts, [active]: next } })
}

export function togglePin(key: SessionKey) {
  workspaceStore.set({ ...current(), pinned: toggled(current().pinned, key) })
}

export function togglePinBot(place: PlaceId, botId: number) {
  const key = `${place}:${String(botId)}`
  workspaceStore.set({ ...current(), pinnedBots: toggled(current().pinnedBots, key) })
}

export function prunePinnedBots(place: PlaceId, liveBotIds: ReadonlySet<number>) {
  const workspace = current()
  const prefix = `${place}:`
  const pinnedBots = workspace.pinnedBots.filter((key) => {
    if (!key.startsWith(prefix)) return true
    const id = Number(key.slice(prefix.length))
    return Number.isInteger(id) && liveBotIds.has(id)
  })
  if (pinnedBots.length === workspace.pinnedBots.length) return
  workspaceStore.set({ ...workspace, pinnedBots })
}

export function unpinBot(place: PlaceId, botId: number) {
  const key = `${place}:${String(botId)}`
  if (current().pinnedBots.includes(key)) togglePinBot(place, botId)
}

export function setSidebarLayout(sidebarOrder: readonly string[], pinnedBots: readonly string[]) {
  workspaceStore.set({ ...current(), sidebarOrder, pinnedBots })
}

function liveKey(key: string, prefix: string, live: ReadonlySet<number>): boolean {
  if (!key.startsWith(prefix)) return true
  const id = Number(key.slice(prefix.length))
  return Number.isInteger(id) && live.has(id)
}

export function pruneSidebarOrder(place: PlaceId, liveBotIds: ReadonlySet<number>, liveGroupIds: ReadonlySet<number>) {
  const workspace = current()
  const sidebarOrder = workspace.sidebarOrder.filter((key) => liveKey(key, `bot:${place}:`, liveBotIds) && liveKey(key, `group:${place}:`, liveGroupIds))
  if (sidebarOrder.length === workspace.sidebarOrder.length) return
  workspaceStore.set({ ...workspace, sidebarOrder })
}

export function renameSidebarKey(from: string, to: string) {
  const workspace = current()
  const rename = (keys: readonly string[]) => [...new Set(keys.map((key) => (key === from ? to : key)))]
  workspaceStore.set({ ...workspace, sidebarOrder: rename(workspace.sidebarOrder), collapsed: rename(workspace.collapsed) })
}

export function forgetSidebarKey(key: string) {
  const workspace = current()
  workspaceStore.set({
    ...workspace,
    sidebarOrder: workspace.sidebarOrder.filter((known) => known !== key),
    collapsed: workspace.collapsed.filter((known) => known !== key),
  })
}

export function toggleCollapsed(key: SessionKey) {
  workspaceStore.set({ ...current(), collapsed: toggled(current().collapsed, key) })
}

export function expandRow(key: string) {
  if (current().collapsed.includes(key)) toggleCollapsed(key)
}

export function markSeen(key: SessionKey, lastActivityMs: number) {
  if ((current().seen[key] ?? 0) >= lastActivityMs) return
  workspaceStore.set({ ...current(), seen: { ...current().seen, [key]: lastActivityMs } })
}

function layoutOf(agentKey: SessionKey): AgentLayout {
  const existing = current().layouts[agentKey]
  if (existing) return existing
  const pane = single(agentKey)
  return { layout: pane, focused: pane.id, zoomed: null }
}

export function openSession(agentKey: SessionKey, key: SessionKey) {
  viewStore.set("terminals")
  const tabs = tabsOf(current().tabs[agentKey], hasDisplay)
  const tab = tabs.open.find((known) => known.kind === "terminal" && known.session === key)
  if (tab) {
    workspaceStore.set({
      ...current(),
      active: agentKey,
      tabs: { ...current().tabs, [agentKey]: selectedTab(tabs, tabId(tab)) },
    })
    return
  }
  const agent = layoutOf(agentKey)
  const showing = paneShowing(agent.layout, key)
  const layout = showing ? agent.layout : replace(agent.layout, agent.focused, key)
  const focused = showing?.id ?? agent.focused
  const zoomed = agent.zoomed !== null && agent.zoomed !== focused ? null : agent.zoomed
  workspaceStore.set({
    ...current(),
    active: agentKey,
    layouts: { ...current().layouts, [agentKey]: { layout, focused, zoomed } },
    tabs: { ...current().tabs, [agentKey]: selectedTab(tabs, TERMINALS) },
  })
}

function changeTabs(agentKey: SessionKey, change: (tabs: AgentTabs) => AgentTabs) {
  const stored = current().tabs[agentKey]
  const next = change(tabsOf(stored, hasDisplay))
  if (sameTabs(stored, next)) return
  workspaceStore.set({ ...current(), tabs: { ...current().tabs, [agentKey]: next } })
}

export function selectTab(agentKey: SessionKey, id: string) {
  changeTabs(agentKey, (tabs) => selectedTab(tabs, id))
}

export function closeTab(agentKey: SessionKey, id: string) {
  changeTabs(agentKey, (tabs) => withoutTab(tabs, id))
}

export function openTab(agentKey: SessionKey, tab: Tab) {
  viewStore.set("terminals")
  workspaceStore.set({
    ...current(),
    active: agentKey,
    layouts: { ...current().layouts, [agentKey]: layoutOf(agentKey) },
    tabs: { ...current().tabs, [agentKey]: withTab(tabsOf(current().tabs[agentKey], hasDisplay), tab, hasDisplay) },
  })
}

let lastBrowserTab = 0

export function openBrowserTab(agentKey: SessionKey, session: SessionKey = agentKey) {
  const tabs = tabsOf(current().tabs[agentKey], hasDisplay)
  const primary: Tab = { kind: "browser", session }
  const primaryId = tabId(primary)
  if (!tabs.open.some((known) => tabId(known) === primaryId)) {
    openTab(agentKey, primary)
    return
  }
  const tab = Math.max(nextBrowserTab(tabs), lastBrowserTab + 1)
  lastBrowserTab = tab
  openTab(agentKey, { kind: "browser", session, tab })
}

export function ensureBrowserTab(agentKey: SessionKey, session: SessionKey = agentKey) {
  if (!hasDisplay(session)) return
  const workspace = current()
  const tabs = tabsOf(workspace.tabs[agentKey], hasDisplay)
  const primary: Tab = { kind: "browser", session }
  const primaryId = tabId(primary)
  if (tabs.open.some((known) => tabId(known) === primaryId)) return
  const active = workspace.active === agentKey && viewStore.get() === "terminals" ? primaryId : tabs.active
  workspaceStore.set({
    ...workspace,
    tabs: { ...workspace.tabs, [agentKey]: { open: [...tabs.open, primary], active } },
  })
}

export function splitPane(paneId: string, edge: Direction, key: SessionKey) {
  withActive((agent) => {
    const result = split(agent.layout, paneId, edge, key)
    return result && { layout: result.layout, focused: result.pane.id, zoomed: null }
  })
}

export function placeSession(paneId: string, edge: Direction, key: SessionKey) {
  withActive((agent) => {
    const showing = paneShowing(agent.layout, key)
    if (showing) return { ...agent, focused: showing.id }
    const result = split(agent.layout, paneId, edge, key)
    return result && { layout: result.layout, focused: result.pane.id, zoomed: null }
  })
}

export function closePane(paneId: string) {
  withActive((agent) => {
    const layout = remove(agent.layout, paneId)
    if (!layout) return null
    const focused = agent.focused === paneId ? (panes(layout)[0]?.id ?? agent.focused) : agent.focused
    return { layout, focused, zoomed: null }
  })
}

export function focusPane(paneId: string) {
  withActive((agent) => (agent.focused === paneId || !findPane(agent.layout, paneId) ? agent : { ...agent, focused: paneId }))
}

export function moveFocus(direction: Direction) {
  withActive((agent) => {
    if (agent.zoomed !== null) return agent
    const target = neighbor(agent.layout, agent.focused, direction)
    return target === null ? agent : { ...agent, focused: target }
  })
}

export function toggleZoom() {
  withActive((agent) => ({ ...agent, zoomed: agent.zoomed === null ? agent.focused : null }))
}

export function resizeSplit(splitId: string, ratio: number) {
  withActive((agent) => ({ ...agent, layout: resize(agent.layout, splitId, ratio) }))
}

export function pruneGone(isGone: (key: SessionKey) => boolean) {
  const workspace = current()
  const keep = (key: SessionKey) => !isGone(key)
  const layouts: Record<SessionKey, AgentLayout> = {}
  let changed = false
  for (const [agentKey, agent] of Object.entries(workspace.layouts)) {
    const live = new Set(panes(agent.layout).map((pane) => pane.session).filter(keep))
    const layout = isGone(agentKey) ? null : prune(agent.layout, live)
    if (layout !== agent.layout) changed = true
    if (!layout) continue
    const ids = new Set(panes(layout).map((pane) => pane.id))
    const focused = ids.has(agent.focused) ? agent.focused : (panes(layout)[0]?.id ?? agent.focused)
    const zoomed = agent.zoomed !== null && ids.has(agent.zoomed) ? agent.zoomed : null
    layouts[agentKey] = layout === agent.layout ? agent : { layout, focused, zoomed }
  }
  const pinned = workspace.pinned.filter(keep)
  const collapsed = workspace.collapsed.filter(keep)
  const seenEntries = Object.entries(workspace.seen).filter(([key]) => keep(key))
  const active = workspace.active !== null && keep(workspace.active) ? workspace.active : null
  const tabs: Record<SessionKey, AgentTabs> = {}
  for (const [agentKey, agentTabs] of Object.entries(workspace.tabs)) {
    const pruned = isGone(agentKey) ? null : pruneTabs(agentTabs, isGone)
    if (pruned !== agentTabs) changed = true
    if (pruned) tabs[agentKey] = pruned
  }
  changed ||=
    pinned.length !== workspace.pinned.length ||
    collapsed.length !== workspace.collapsed.length ||
    seenEntries.length !== Object.keys(workspace.seen).length ||
    active !== workspace.active
  if (!changed) return
  workspaceStore.set({ ...workspace, pinned, collapsed, seen: Object.fromEntries(seenEntries), layouts, tabs, active })
}
