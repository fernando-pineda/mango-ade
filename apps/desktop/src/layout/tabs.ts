import * as v from "valibot"

import type { SessionKey } from "@/layout/tree"

export type TabKind = "display" | "browser"
export type Tab = { kind: TabKind; session: SessionKey }
export type AgentTabs = { open: readonly Tab[]; active: string }

export const TERMINALS = "terminals"

export const agentTabsSchema = v.object({
  open: v.array(v.object({ kind: v.picklist(["display", "browser"]), session: v.string() })),
  active: v.string(),
})

export const savedTabsSchema = v.optional(v.record(v.string(), agentTabsSchema), {})

export function tabId(tab: Tab): string {
  return `${tab.kind}:${tab.session}`
}

export function hasDisplay(session: SessionKey): boolean {
  return session.startsWith("host:")
}

function withActive(open: readonly Tab[], active: string): AgentTabs {
  return { open, active: active === TERMINALS || open.some((tab) => tabId(tab) === active) ? active : TERMINALS }
}

export function tabsOf(stored: AgentTabs | undefined, agentKey: SessionKey): AgentTabs {
  if (!stored) {
    const open: Tab[] = hasDisplay(agentKey)
      ? [
          { kind: "display", session: agentKey },
          { kind: "browser", session: agentKey },
        ]
      : []
    return { open, active: TERMINALS }
  }
  const open = stored.open.filter((tab) => hasDisplay(tab.session))
  return open.length === stored.open.length ? stored : withActive(open, stored.active)
}

export function selectedTab(tabs: AgentTabs, id: string): AgentTabs {
  if (tabs.active === id) return tabs
  return withActive(tabs.open, id).active === id ? { ...tabs, active: id } : tabs
}

export function withTab(tabs: AgentTabs, tab: Tab): AgentTabs {
  if (!hasDisplay(tab.session)) return tabs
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
