import { useMemo } from "react"
import { Button, Chip, EmptyState, IconButton, Stack } from "rift-ds"

import { useNetworkOnline } from "@/bots/background-sync"
import type { BotSlashCommand } from "@/bots/commands"

import {
  formatTerminalFallbackAttachments,
  splitNativeAttachmentPaths,
} from "@/components/ai-elements/prompt-attachments"
import { pasteFiles, sendInput, type PlaceSnapshot } from "@/lib/ipc"
import { isConnected, placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { timelineStore } from "@/notifications/targets"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import type { SessionEntry, SessionKey } from "@/state/places"
import { workspaceStore } from "@/state/workspace"

import { MobileComposer, type ComposerAction } from "./mobile-composer"
import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { agentFamily, encodeTerminalPrompt, encodeTouchKey, offlineBannerMessage } from "./mobile-places"
import { MobileTerminal } from "./mobile-terminal"

const SESSION_COMMANDS: readonly BotSlashCommand[] = [
  { id: "clear", name: "clear", description: "Clear terminal output", insert: "/clear" },
  { id: "help", name: "help", description: "Show available commands", insert: "/help" },
  { id: "compact", name: "compact", description: "Compact conversation context", insert: "/compact" },
  { id: "status", name: "status", description: "Check current session status", insert: "/status" },
  { id: "plan", name: "plan", description: "Draft a step-by-step plan", insert: "/plan " },
  { id: "review", name: "review", description: "Review pending code changes", insert: "/review " },
]

export function MobileAgentView({
  places,
  sessions,
  active,
  resizePaused = false,
  onOpenDrawer,
  onSelectSession,
  onNewAgent,
  onOpenSettings,
}: {
  places: readonly PlaceSnapshot[]
  sessions: ReadonlyMap<SessionKey, SessionEntry>
  active: SessionEntry | null
  resizePaused?: boolean
  onOpenDrawer: () => void
  onSelectSession: (entry: SessionEntry) => void
  onNewAgent: () => void
  onOpenSettings: () => void
}) {
  const online = useNetworkOnline()
  const seen = workspaceStore.use((state) => state.seen)
  const family = useMemo(() => (active === null ? [] : agentFamily(sessions, active)), [sessions, active])
  const remotes = places
  const primary = remotes[0]
  const anyConnected = remotes.some(isConnected)
  const activePlace = active === null ? undefined : remotes.find((snapshot) => snapshot.place === active.place)
  const offlineMessage = offlineBannerMessage(online, active === null ? remotes : activePlace)
  const offline = offlineMessage !== null
  const anyOnline = anyConnected && online

  if (active === null) {
    return (
      <Stack className="min-h-0 flex-1" data-screen="mobile-agent-empty">
        <MobileHeader
          subtitle={
            anyConnected
              ? `${String(remotes.length)} machine${remotes.length === 1 ? "" : "s"}`
              : primary
                ? `${primary.label} · ${placeText(primary)}`
                : "No machines configured"
          }
          title="Mango"
          trailing={
            anyOnline ? <IconButton icon="add" label="New agent" variant="tertiary" onClick={onNewAgent} /> : null
          }
          onOpenDrawer={onOpenDrawer}
        />

        <MobileOfflineBanner message={offlineMessage} />

        <Stack align="center" className="min-h-0 flex-1 px-6" justify="center">
          <EmptyState
            action={
              anyOnline ? (
                <Button label="Start agent" onClick={onNewAgent} />
              ) : (
                <Button label="Machine settings" onClick={onOpenSettings} />
              )
            }
            description={
              anyOnline
                ? "Start an agent on a machine or open the drawer to switch views."
                : primary
                  ? `${primary.label} status: ${placeText(primary)}.`
                  : "Add a Tailscale machine in Settings to connect."
            }
            icon="terminal"
            title={anyOnline ? "No active agents" : primary ? `Connecting to ${primary.label}` : "No machines configured"}
          />
        </Stack>
      </Stack>
    )
  }

  const actions: ComposerAction[] = [
    {
      id: "timeline",
      label: "Timeline",
      icon: "auto_awesome",
      onSelect: () => {
        timelineStore.set(active.key)
      },
    },
    {
      id: "new-agent",
      label: "New agent",
      icon: "add",
      disabled: offline,
      onSelect: onNewAgent,
    },
    {
      id: "close-session",
      label: "Close session",
      icon: "delete",
      destructive: true,
      disabled: offline,
      onSelect: () => {
        requestClose(active.key)
      },
    },
  ]

  return (
    <Stack className="min-h-0 flex-1" data-screen="mobile-agent">
      <MobileHeader
        leadingExtra={<StateIndicator state={indicatorState(active, active.session.lastActivityMs > (seen[active.key] ?? 0))} />}
        subtitle={active.session.statusText ?? `${active.placeLabel} · ${active.session.cwd}`}
        title={active.session.name}
        trailing={
          <IconButton disabled={offline} icon="add" label="New agent" variant="tertiary" onClick={onNewAgent} />
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      {family.length > 1 ? (
        <Stack className="mobile-scroll shrink-0 overflow-x-auto px-3 py-2" data-slot="mobile-family-strip" direction="row" gap="100">
          {family.map((member) => (
            <Chip
              key={member.key}
              aria-pressed={member.key === active.key}
              data-mobile-tab={member.key}
              icon={<StateIndicator state={indicatorState(member, member.session.lastActivityMs > (seen[member.key] ?? 0))} />}
              label={member.session.name}
              selected={member.key === active.key}
              size="compact"
              tone="neutral"
              onClick={() => {
                onSelectSession(member)
              }}
            />
          ))}
        </Stack>
      ) : null}

      <MobileTerminal paused={resizePaused} place={active.place} session={active.session.id} />

      <MobileComposer
        actions={actions}
        commands={SESSION_COMMANDS}
        disabled={!active.session.running || offline}
        placeholder={
          offline
            ? "Offline — waiting to reconnect"
            : active.session.running
              ? `Message ${active.session.name}`
              : "Session ended"
        }
        onSubmit={async ({ text, files }) => {
          const parts: string[] = []
          if (files.length > 0) {
            const { nativePaths, fallbackFiles } = splitNativeAttachmentPaths(files)
            if (nativePaths.length > 0) {
              const pasted = await pasteFiles(active.place, active.session.id, nativePaths, () => {}).catch((failure: unknown) => {
                report(failure)
                return ""
              })
              if (pasted.trim().length > 0) parts.push(pasted.trim())
            }
            if (fallbackFiles.length > 0) {
              const fallback = formatTerminalFallbackAttachments(fallbackFiles)
              if (fallback.length > 0) parts.push(fallback)
            }
          }
          if (text.length > 0) parts.push(text)
          const combined = parts.join(" ").trim()
          if (combined.length === 0) return
          sendInput(active.place, active.session.id, encodeTerminalPrompt(combined)).catch(report)
        }}
        onTouchKey={(key) => {
          sendInput(active.place, active.session.id, encodeTouchKey(key.sequence)).catch(report)
        }}
      />
    </Stack>
  )
}
