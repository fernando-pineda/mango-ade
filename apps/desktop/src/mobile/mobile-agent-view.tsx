import { RiAddLine, RiDeleteBinLine, RiSparkling2Line, RiTerminalBoxLine } from "@remixicon/react"
import { useMemo } from "react"

import { Button } from "@/components/base/buttons/button"
import { NewSessionMenu } from "@/dialogs/new-session-menu"
import type { PlaceSnapshot } from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { isConnected, placeText } from "@/lib/place-status"
import { cx } from "@/utils/cx"
import { timelineStore } from "@/notifications/targets"
import { indicatorState } from "@/sidebar/session-row"
import { StateIndicator } from "@/sidebar/state-indicator"
import { requestClose } from "@/state/close-confirmation"
import { newSessionStore } from "@/state/new-session"
import type { SessionEntry, SessionKey } from "@/state/places"
import { workspaceStore } from "@/state/workspace"

import type { ComposerAction } from "./mobile-composer"
import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { agentFamily, offlineBannerMessage } from "./mobile-places"
import { useReconnectablePlaces } from "./mobile-reconnect"
import { MobileSessionInput } from "./mobile-session-input"
import { MobileTerminal } from "./mobile-terminal"

export function MobileAgentView({
  places,
  sessions,
  active,
  resizePaused = false,
  onOpenDrawer,
  onSelectSession,
  onOpenSettings,
}: {
  places: readonly PlaceSnapshot[]
  sessions: ReadonlyMap<SessionKey, SessionEntry>
  active: SessionEntry | null
  resizePaused?: boolean
  onOpenDrawer: () => void
  onSelectSession: (entry: SessionEntry) => void
  onOpenSettings: () => void
}) {
  const online = useNetworkOnline()
  const seen = workspaceStore.use((state) => state.seen)
  const family = useMemo(() => (active === null ? [] : agentFamily(sessions, active)), [sessions, active])
  const remotes = places
  const primary = remotes[0]
  const anyConnected = remotes.some(isConnected)
  const activePlace = active === null ? undefined : remotes.find((snapshot) => snapshot.place === active.place)
  const bannerTarget = active === null ? remotes : activePlace
  const offlineMessage = offlineBannerMessage(online, bannerTarget)
  const reconnect = useReconnectablePlaces(online, bannerTarget)
  const offline = offlineMessage !== null
  const anyOnline = anyConnected && online

  if (active === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-agent-empty">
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
              <NewSessionMenu
                trigger={
                  <button
                    aria-label="New session"
                    className="flex size-9 items-center justify-center rounded-xl text-text-secondary active:bg-background-tertiary-default"
                    type="button"
                  />
                }
                triggerContent={<RiAddLine size={18} />}
              />
            ) : null
          }
          onOpenDrawer={onOpenDrawer}
        />

        <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-background-tertiary-default text-foreground-icon-secondary">
            <RiTerminalBoxLine size={24} />
          </div>
          <div className="max-w-xs space-y-1">
            <p className="text-headline-medium text-text-primary">
              {anyOnline ? "No active agents" : primary ? `Connecting to ${primary.label}` : "No machines configured"}
            </p>
            <p className="text-body-2-regular text-text-secondary">
              {anyOnline
                ? "Start an agent on a machine or open the drawer to switch views."
                : primary
                  ? `${primary.label} status: ${placeText(primary)}.`
                  : "Add a Tailscale machine in Settings to connect."}
            </p>
          </div>
          {anyOnline ? (
            <div className="flex gap-2">
              <Button
                size="small"
                onClick={() => {
                  newSessionStore.set("agent")
                }}
              >
                Start agent
              </Button>
              <Button
                variant="secondary"
                size="small"
                onClick={() => {
                  newSessionStore.set("terminal")
                }}
              >
                Start terminal
              </Button>
            </div>
          ) : (
            <Button size="small" onClick={onOpenSettings}>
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
      icon: <RiSparkling2Line size={14} />,
      onSelect: () => {
        timelineStore.set(active.key)
      },
    },
    {
      id: "new-agent",
      label: "New agent",
      icon: <RiSparkling2Line size={14} />,
      disabled: offline,
      onSelect: () => {
        newSessionStore.set("agent")
      },
    },
    {
      id: "new-terminal",
      label: "New terminal",
      icon: <RiTerminalBoxLine size={14} />,
      disabled: offline,
      onSelect: () => {
        newSessionStore.set("terminal")
      },
    },
    {
      id: "close-session",
      label: "Close session",
      icon: <RiDeleteBinLine size={14} />,
      destructive: true,
      disabled: offline,
      onSelect: () => {
        requestClose(active.key)
      },
    },
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-agent">
      <MobileHeader
        leadingExtra={<StateIndicator state={indicatorState(active, active.session.lastActivityMs > (seen[active.key] ?? 0))} />}
        subtitle={active.session.statusText ?? `${active.placeLabel} · ${active.session.cwd}`}
        title={active.session.name}
        trailing={
          <NewSessionMenu
            disabled={offline}
            trigger={
              <button
                aria-label="New session"
                className="flex size-9 items-center justify-center rounded-xl text-text-secondary active:bg-background-tertiary-default disabled:pointer-events-none disabled:opacity-40"
                type="button"
              />
            }
            triggerContent={<RiAddLine size={18} />}
          />
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />

      {family.length > 1 ? (
        <div
          className="mobile-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-separator-border bg-background-full px-3 py-2"
          data-slot="mobile-family-strip"
        >
          {family.map((member) => {
            const current = member.key === active.key
            return (
              <button
                key={member.key}
                className={cx(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption-1-medium transition-colors",
                  current
                    ? "border-border-button-hover bg-background-tertiary-default text-text-primary"
                    : "border-separator-border bg-background-secondary-default text-text-secondary active:bg-background-tertiary-default",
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

      <MobileSessionInput actions={actions} entry={active} name={active.session.name} offline={offline} />
    </div>
  )
}
