import { findPane } from "@/layout/tree"
import type { PlaceSnapshot, Settings } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import type { SessionEntry, SessionKey } from "@/state/places"
import type { AgentLayout } from "@/state/workspace"

export type TouchKey = {
  id: string
  label: string
  sequence: string
  group: "control" | "nav"
}

export const TOUCH_KEYS: readonly TouchKey[] = [
  { id: "esc", label: "Esc", sequence: "\x1b", group: "control" },
  { id: "tab", label: "Tab", sequence: "\t", group: "control" },
  { id: "shift-tab", label: "⇧Tab", sequence: "\x1b[Z", group: "control" },
  { id: "ctrl-c", label: "^C", sequence: "\x03", group: "control" },
  { id: "ctrl-d", label: "^D", sequence: "\x04", group: "control" },
  { id: "ctrl-z", label: "^Z", sequence: "\x1a", group: "control" },
  { id: "ctrl-l", label: "^L", sequence: "\x0c", group: "control" },
  { id: "up", label: "↑", sequence: "\x1b[A", group: "nav" },
  { id: "down", label: "↓", sequence: "\x1b[B", group: "nav" },
  { id: "left", label: "←", sequence: "\x1b[D", group: "nav" },
  { id: "right", label: "→", sequence: "\x1b[C", group: "nav" },
  { id: "enter", label: "↵", sequence: "\r", group: "nav" },
]

const encoder = new TextEncoder()

export function hostPlace(places: readonly PlaceSnapshot[]): PlaceSnapshot | undefined {
  return places.find((snapshot) => snapshot.place === "host")
}

export function hostPlaces(places: readonly PlaceSnapshot[]): PlaceSnapshot[] {
  const host = hostPlace(places)
  return host === undefined ? [] : [host]
}

export function hostSessions(sessions: ReadonlyMap<SessionKey, SessionEntry>): ReadonlyMap<SessionKey, SessionEntry> {
  const filtered = new Map<SessionKey, SessionEntry>()
  for (const [key, entry] of sessions) {
    if (entry.place === "host") filtered.set(key, entry)
  }
  return filtered
}

export function needsHostSetup(places: readonly PlaceSnapshot[], settings: Settings | null): boolean {
  if (hostPlace(places) !== undefined) return false
  if (settings === null) return false
  return settings.host === null
}

export function workspaceSelectedKey(workspace: {
  active: SessionKey | null
  layouts: Readonly<Record<SessionKey, AgentLayout>>
}): SessionKey | null {
  if (workspace.active === null) return null
  const agent = workspace.layouts[workspace.active]
  if (!agent) return workspace.active
  return findPane(agent.layout, agent.focused)?.session ?? workspace.active
}

export function resolveActiveMobileSession(
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  requested: SessionKey | null,
): SessionEntry | null {
  if (requested !== null) {
    const direct = sessions.get(requested)
    if (direct !== undefined) return direct
  }
  const firstRoot = [...sessions.values()].find((entry) => entry.parentKey === null)
  return firstRoot ?? sessions.values().next().value ?? null
}

export function agentFamily(
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
  active: SessionEntry,
): SessionEntry[] {
  const family: SessionEntry[] = []
  const root = sessions.get(active.agentKey)
  if (root !== undefined) family.push(root)
  for (const entry of sessions.values()) {
    if (entry.agentKey === active.agentKey && entry.key !== active.agentKey) {
      family.push(entry)
    }
  }
  return family
}

export function encodeTerminalPrompt(text: string): Uint8Array {
  return encoder.encode(text.replace(/\r?\n/g, "\r") + "\r")
}

export function encodeTouchKey(sequence: string): Uint8Array {
  return encoder.encode(sequence)
}

export function offlineBannerMessage(online: boolean, host: PlaceSnapshot | undefined): string | null {
  if (!online) return "Offline — reconnecting…"
  if (host === undefined) return "Connecting to Host…"
  switch (host.status.kind) {
    case "connected":
      return null
    case "lost":
      return "Connection lost — reconnecting…"
    case "unreachable":
      return "Host unreachable — retrying…"
    case "connecting":
      return "Connecting to Host…"
    case "updating":
      return null
    case "mismatch":
    case "unsupported":
    case "invalid":
      return `${host.label} — ${placeText(host)}`
  }
}
