import type { Direction } from "@/layout/tree"
import { findPane, paneShowing } from "@/layout/tree"
import { botsStore, botTerminals } from "@/bots/store"
import { LOGIN_SHELL, shellLine } from "@/lib/command-line"
import {
  createBotWorker,
  createSession,
  renameSession,
  type BrowserOpenedEvent,
  type PlaceId,
  type SplitRequest,
} from "@/lib/ipc"
import { withoutTrailingSlash } from "@/dialogs/directory-path"
import { placesStore, sessionKey, type SessionKey } from "@/state/places"
import { rememberDir } from "@/state/recent-dirs"
import { ensureBrowserTab, openSession, openTab, placeSession, splitPane, workspaceStore } from "@/state/workspace"

export async function newAgent(place: PlaceId, name: string, cwd: string | null, line: string): Promise<void> {
  const session = await createSession({ place, parent: null, name, cwd, command: shellLine(line) })
  if (cwd !== null) rememberDir(place, withoutTrailingSlash(cwd))
  const key = sessionKey(place, session.id)
  openSession(key, key)
}

export async function newBotWorker(
  place: PlaceId,
  bot: number,
  name: string,
  cwd: string | null,
  line: string,
): Promise<void> {
  const session = await createBotWorker({ place, bot, name, cwd, command: shellLine(line) })
  if (cwd !== null) rememberDir(place, withoutTrailingSlash(cwd))
  const key = sessionKey(place, session.id)
  openSession(key, key)
}

async function newShell(agentKey: SessionKey, cwdFrom: SessionKey): Promise<SessionKey | null> {
  const { sessions } = placesStore.get()
  const agent = sessions.get(agentKey)
  if (!agent || botTerminals(botsStore.get()).has(agentKey)) return null
  const source = sessions.get(cwdFrom)
  const cwd = source && source.place === agent.place ? source.session.cwd : agent.session.cwd
  const session = await createSession({
    place: agent.place,
    parent: agent.session.id,
    name: "shell",
    cwd,
    command: LOGIN_SHELL,
  })
  return sessionKey(agent.place, session.id)
}

export async function splitFocused(edge: Direction): Promise<void> {
  const { active, layouts } = workspaceStore.get()
  const agent = active === null ? undefined : layouts[active]
  if (active === null || !agent) return
  const pane = findPane(agent.layout, agent.focused)
  if (!pane) return
  const key = await newShell(active, pane.session)
  if (key !== null) splitPane(pane.id, edge, key)
}

export async function newTerminalTab(agentKey: SessionKey): Promise<void> {
  const { layouts } = workspaceStore.get()
  const agent = layouts[agentKey]
  const pane = agent ? findPane(agent.layout, agent.focused) : undefined
  const key = await newShell(agentKey, pane?.session ?? agentKey)
  if (key !== null) openTab(agentKey, { kind: "terminal", session: key })
}

export async function newSessionIn(agentKey: SessionKey): Promise<void> {
  openSession(agentKey, agentKey)
  await splitFocused("right")
}

export function splitBeside({ place, origin, session, edge }: SplitRequest): void {
  const { active, layouts } = workspaceStore.get()
  const agent = active === null ? undefined : layouts[active]
  const pane = agent && paneShowing(agent.layout, sessionKey(place, origin))
  if (pane) placeSession(pane.id, edge, sessionKey(place, session))
}

export function browserOpened({ place, session }: BrowserOpenedEvent): void {
  const key = sessionKey(place, session)
  const entry = placesStore.get().sessions.get(key)
  const agentKey = entry?.agentKey ?? key
  ensureBrowserTab(agentKey, key)
}

export async function renameTo(key: SessionKey, name: string): Promise<void> {
  const entry = placesStore.get().sessions.get(key)
  if (entry) await renameSession(entry.place, entry.session.id, name)
}
