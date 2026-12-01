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

const NOTIFICATION_TITLE = "Mango needs you"

const STATE_PHRASES: Record<Exclude<SessionEntry["session"]["state"], null>, string> = {
  waiting: "is waiting",
  done: "is done",
  working: "is working",
}

function isMainSession(entry: SessionEntry): boolean {
  return entry.parentKey === null && entry.session.parent === null && entry.agentKey === entry.key
}

function directoryLabel(cwd: string, sessionName: string): string | null {
  const trimmed = cwd.trim().replace(/[/\\]+$/, "")
  if (trimmed === "") return null
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  const folder = trimmed.slice(cut + 1)
  if (folder === "" || folder.toLowerCase() === sessionName.toLowerCase()) return null
  return folder
}

function notificationBody(entry: SessionEntry): string {
  const { session } = entry
  const name = session.name.trim() || "Agent"
  const statePhrase = session.state === null ? null : STATE_PHRASES[session.state]
  const headline = statePhrase === null ? name : `${name} ${statePhrase}`
  const place = entry.placeLabel.trim()
  const summary = place === "" ? headline : `${headline} · ${place}`
  const status = session.statusText?.trim() ?? ""
  const detail = status !== "" ? status : directoryLabel(session.cwd, name)
  return detail === null ? summary : `${summary}\n${detail}`
}

export function focusedSession(workspace: Focus, view: View, windowFocused: boolean, mobile = false): SessionKey | null {
  if (!windowFocused || view !== "terminals" || workspace.active === null) return null
  if (!mobile) {
    const tabs = tabsOf(workspace.tabs[workspace.active], () => true)
    if (tabs.active !== TERMINALS) {
      const tab = tabs.open.find((known) => tabId(known) === tabs.active)
      return tab?.kind === "terminal" ? tab.session : null
    }
  }
  const agent = workspace.layouts[workspace.active]
  if (!agent) return mobile ? workspace.active : null
  return findPane(agent.layout, agent.focused)?.session ?? (mobile ? workspace.active : null)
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
    if (!isMainSession(entry) || entry.key === focused) return false
    if (state !== "waiting" && state !== "done") return false
    const before = previous.get(entry.key)
    return before !== undefined && isMainSession(before) && before.session.state !== state
  })
}

export const AGENT_ACTIONS = "agent"

export function notificationOptions(entry: SessionEntry) {
  return {
    title: NOTIFICATION_TITLE,
    body: notificationBody(entry),
    actionTypeId: entry.session.running ? AGENT_ACTIONS : undefined,
    extra: { key: entry.key },
  }
}
