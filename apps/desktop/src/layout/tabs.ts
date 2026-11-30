import * as v from "valibot"

import type { SessionKey } from "@/layout/tree"

export type Tab = { kind: "terminal"; session: SessionKey } | { kind: "browser"; session: SessionKey }
export type AgentTabs = { open: readonly Tab[]; active: string }
export type HasDisplay = (session: SessionKey) => boolean

export const TERMINALS = "terminals"

const savedTabSchema = v.pipe(
  v.object({ kind: v.picklist(["display", "browser", "terminal"]), session: v.string() }),
  v.transform(({ kind, session }): Tab => ({ kind: kind === "terminal" ? "terminal" : "browser", session })),
)

const agentTabsSchema = v.pipe(
  v.object({ open: v.array(savedTabSchema), active: v.string() }),
  v.transform(
    ({ open, active }): AgentTabs => ({
      open: open.filter((tab, at) => open.findIndex((known) => tabId(known) === tabId(tab)) === at),
      active: active.replace(/^display:/, "browser:"),
    }),
  ),
)

export const savedTabsSchema = v.optional(v.record(v.string(), agentTabsSchema), {})

export function tabId(tab: Tab): string {
  return `${tab.kind}:${tab.session}`
}

function withActive(open: readonly Tab[], active: string): AgentTabs {
  return { open, active: active === TERMINALS || open.some((tab) => tabId(tab) === active) ? active : TERMINALS }
}

export function tabsOf(stored: AgentTabs | undefined, hasDisplay: HasDisplay): AgentTabs {
  const open = (stored?.open ?? []).filter((tab) => tab.kind === "terminal" || hasDisplay(tab.session))
  return withActive(open, stored?.active ?? TERMINALS)
}

export function isClosable(): boolean {
  return true
}

export function selectedTab(tabs: AgentTabs, id: string): AgentTabs {
  if (tabs.active === id) return tabs
  return withActive(tabs.open, id).active === id ? { ...tabs, active: id } : tabs
}

export function withTab(tabs: AgentTabs, tab: Tab, hasDisplay: HasDisplay): AgentTabs {
  if (tab.kind === "browser" && !hasDisplay(tab.session)) return tabs
  const id = tabId(tab)
  const open = tabs.open.some((known) => tabId(known) === id) ? tabs.open : [...tabs.open, tab]
  return open === tabs.open && tabs.active === id ? tabs : { open, active: id }
}

export function withoutTab(tabs: AgentTabs, id: string): AgentTabs {
  const index = tabs.open.findIndex((tab) => tabId(tab) === id)
  if (index === -1) return tabs
  const open = tabs.open.filter((_, at) => at !== index)
  if (tabs.active !== id) return { open, active: tabs.active }
  const left = tabs.open[index - 1]
  return { open, active: left ? tabId(left) : TERMINALS }
}

export function pruneTabs(tabs: AgentTabs, isGone: (key: SessionKey) => boolean): AgentTabs {
  const open = tabs.open.filter((tab) => !isGone(tab.session))
  return open.length === tabs.open.length ? tabs : withActive(open, tabs.active)
}

export function sameTabs(a: AgentTabs | undefined, b: AgentTabs): boolean {
  return a !== undefined && a.active === b.active && a.open.map(tabId).join() === b.open.map(tabId).join()
}