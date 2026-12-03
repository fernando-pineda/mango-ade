import { useMemo } from "react"

import { useNetworkOnline } from "@/bots/background-sync"

import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { Button } from "@/components/ui/button"
import {
  formatTerminalFallbackAttachments,
  splitNativeAttachmentPaths,
} from "@/components/ai-elements/prompt-attachments"
import type { PromptInputCommand, PromptInputMessage } from "@/components/ai-elements/prompt-input"
import { pasteFiles, sendInput, type PlaceSnapshot } from "@/lib/ipc"
import { isConnected, placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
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

const SESSION_COMMANDS: readonly PromptInputCommand[] = [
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
      <div className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-agent-empty">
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
            anyOnline ? (
              <button
                aria-label="New agent"
                className="flex size-9 items-center justify-center rounded-xl text-white/75 active:bg-white/[0.1]"
                type="button"
                onClick={onNewAgent}
              >
                <PlusIcon size={18} />
              </button>
            ) : null
          }
          onOpenDrawer={onOpenDrawer}
        />

        <MobileOfflineBanner message={offlineMessage} />

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl border border-white/[0.1] bg-[#111114] text-white/70">
            <TerminalIcon size={24} />
          </div>
          <div className="max-w-xs space-y-1">
            <p className="text-[16px] font-medium text-white">
              {anyOnline ? "No active agents" : primary ? `Connecting to ${primary.label}` : "No machines configured"}
            </p>
            <p className="text-[13px] text-white/50">
              {anyOnline
                ? "Start an agent on a machine or open the drawer to switch views."
                : primary
                  ? `${primary.label} status: ${placeText(primary)}.`
                  : "Add a Tailscale machine in Settings to connect."}
            </p>
          </div>
          {anyOnline ? (
            <Button type="button" onClick={onNewAgent}>
              Start agent
            </Button>
          ) : (
            <Button type="button" onClick={onOpenSettings}>
              Machine settings
            </Button>
          )}
        </div>
      </div>
    )
  }

  const actions: ComposerAction[] = [
    {
      id: "timeline",
      label: "Timeline",
      icon: <SparklesIcon size={14} />,
      onSelect: () => {
        timelineStore.set(active.key)
      },
    },
    {
      id: "new-agent",
      label: "New agent",
      icon: <PlusIcon size={14} />,
      disabled: offline,
      onSelect: onNewAgent,
    },
    {
      id: "close-session",
      label: "Close session",
      icon: <Trash2Icon size={14} />,
      destructive: true,
      disabled: offline,
      onSelect: () => {
        requestClose(active.key)
      },
    },
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-agent">
      <MobileHeader
        leadingExtra={<StateIndicator state={indicatorState(active, active.session.lastActivityMs > (seen[active.key] ?? 0))} />}
        subtitle={active.session.statusText ?? `${active.placeLabel} · ${active.session.cwd}`}
        title={active.session.name}
        trailing={
          <button
            aria-label="New agent"
            className="flex size-9 items-center justify-center rounded-xl text-white/75 active:bg-white/[0.1] disabled:pointer-events-none disabled:opacity-40"
            disabled={offline}
            type="button"
            onClick={onNewAgent}
          >
            <PlusIcon size={18} />
          </button>
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      {family.length > 1 ? (
        <div
          className="mobile-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/[0.08] bg-[#070709] px-3 py-2"
          data-slot="mobile-family-strip"
        >
          {family.map((member) => {
            const current = member.key === active.key
            return (
              <button
                key={member.key}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors",
                  current
                    ? "border-white/[0.2] bg-white/[0.12] text-white"
                    : "border-white/[0.07] bg-white/[0.03] text-white/55 active:bg-white/[0.08]",
                )}
                data-mobile-tab={member.key}
                type="button"
                onClick={() => {
                  onSelectSession(member)
                }}
              >
                <StateIndicator state={indicatorState(member, member.session.lastActivityMs > (seen[member.key] ?? 0))} />
                <span className="max-w-36 truncate">{member.session.name}</span>
              </button>
            )
          })}
        </div>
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
        showTouchKeys
        onSubmit={async ({ text, files }: PromptInputMessage) => {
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
    </div>
  )
}
