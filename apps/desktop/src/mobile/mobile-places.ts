import { findPane } from "@/layout/tree"
import { isLocalPlace, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { isConnected, placeText } from "@/lib/place-status"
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

export function remotePlaces(places: readonly PlaceSnapshot[]): PlaceSnapshot[] {
  return places.filter((snapshot) => !isLocalPlace(snapshot.place))
}

export function remoteSessions(
  sessions: ReadonlyMap<SessionKey, SessionEntry>,
): ReadonlyMap<SessionKey, SessionEntry> {
  const filtered = new Map<SessionKey, SessionEntry>()
  for (const [key, entry] of sessions) {
    if (!isLocalPlace(entry.place)) filtered.set(key, entry)
  }
  return filtered
}

export function primaryRemotePlace(places: readonly PlaceSnapshot[]): PlaceSnapshot | undefined {
  return remotePlaces(places)[0]
}

export function needsHostSetup(places: readonly PlaceSnapshot[], settings: Settings | null): boolean {
  if (remotePlaces(places).length > 0) return false
  if (settings === null) return false
  return settings.hosts.length === 0 && settings.host === null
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

export const PROMPT_SETTLE_MS = 300

export function encodeTerminalPaste(text: string, bracketed: boolean): Uint8Array {
  const body = text.replace(/\r?\n/g, "\r")
  return encoder.encode(bracketed ? `\x1b[200~${body}\x1b[201~` : body)
}

export async function submitTerminalPrompt(
  send: (bytes: Uint8Array) => Promise<unknown>,
  text: string,
  bracketed: boolean,
): Promise<void> {
  await send(encodeTerminalPaste(text, bracketed))
  await new Promise<void>((resolve) => {
    setTimeout(resolve, PROMPT_SETTLE_MS)
  })
  await send(encodeTouchKey("\r"))
}

const sendQueues = new Map<SessionKey, Promise<void>>()

export function enqueueTerminalSend(key: SessionKey, task: () => Promise<void>): Promise<void> {
  const next = (sendQueues.get(key) ?? Promise.resolve()).catch(() => undefined).then(task)
  sendQueues.set(key, next)
  const release = () => {
    if (sendQueues.get(key) === next) sendQueues.delete(key)
  }
  next.then(release, release)
  return next
}

export function encodeTouchKey(sequence: string): Uint8Array {
  return encoder.encode(sequence)
}

export function isPlaceList(
  target: PlaceSnapshot | undefined | readonly PlaceSnapshot[],
): target is readonly PlaceSnapshot[] {
  return Array.isArray(target)
}

function placeBanner(place: PlaceSnapshot | undefined, connecting: string): string | null {
  if (place === undefined) return connecting
  switch (place.status.kind) {
    case "connected":
      return null
    case "lost":
      return "Connection lost — reconnecting…"
    case "unreachable":
      return "Host unreachable — retrying…"
    case "connecting":
      return connecting
    case "updating":
      return null
    case "mismatch":
    case "unsupported":
    case "invalid":
      return `${place.label} — ${placeText(place)}`
  }
}

export function offlineBannerMessage(
  online: boolean,
  target: PlaceSnapshot | undefined | readonly PlaceSnapshot[],
): string | null {
  if (!online) return "Offline — reconnecting…"
  if (!isPlaceList(target)) return placeBanner(target, "Connecting to Host…")
  const remotes = target.filter((snapshot) => !isLocalPlace(snapshot.place))
  if (remotes.some(isConnected)) return null
  return placeBanner(remotes[0], "Connecting…")
}
