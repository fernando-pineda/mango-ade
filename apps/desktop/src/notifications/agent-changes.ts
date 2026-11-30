import { type AgentTabs, tabId, tabsOf, TERMINALS } from "@/layout/tabs"
import { findPane } from "@/layout/tree"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { View } from "@/state/view"
import type { AgentLayout } from "@/state/workspace"

type Focus = {
  active: SessionKey | null
  layouts: Readonly<Record<SessionKey, AgentLayout>>
  tabs: Readonly<Record<SessionKey, AgentTabs>>
}

export function focusedSession(workspace: Focus, view: View, windowFocused: boolean): SessionKey | null {
  if (!windowFocused || view !== "terminals" || workspace.active === null) return null
  const tabs = tabsOf(workspace.tabs[workspace.active], () => true)
  if (tabs.active !== TERMINALS) {
    const tab = tabs.open.find((known) => tabId(known) === tabs.active)
    return tab?.kind === "terminal" ? tab.session : null
  }
  const agent = workspace.layouts[workspace.active]
  if (!agent) return null
  return findPane(agent.layout, agent.focused)?.session ?? null
}

export function agentsToNotify(
  previous: ReadonlyMap<SessionKey, SessionEntry>,
  next: ReadonlyMap<SessionKey, SessionEntry>,
  focused: SessionKey | null,
  enabled: boolean,
): SessionEntry[] {
  if (!enabled) return []
  return [...next.values()].filter((entry) => {
    const state = entry.session.state
    if (entry.parentKey !== null || entry.key === focused) return false
    if (state !== "waiting" && state !== "done") return false
    const before = previous.get(entry.key)
    return before !== undefined && before.session.state !== state
  })
}

export const AGENT_ACTIONS = "agent"

export function notificationOptions(entry: SessionEntry) {
  const { session } = entry
  return {
    title: session.state === "waiting" ? `${session.name} is waiting` : `${session.name} is done`,
    body: session.statusText ?? entry.placeLabel,
    actionTypeId: session.running ? AGENT_ACTIONS : undefined,
    extra: { key: entry.key },
  }
}
