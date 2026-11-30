import { lazy, Suspense, useCallback, useMemo, useState } from "react"

import { BotDialogs } from "@/bots/bot-dialogs"
import { CloseDialog } from "@/dialogs/close-dialog"
import { QuickReplyDialog } from "@/notifications/quick-reply-dialog"
import { useSettings } from "@/settings/use-settings"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"
import { TimelineDialog } from "@/timeline/timeline-dialog"

import { MobileAgentView } from "./mobile-agent-view"
import { MobileDrawer } from "./mobile-drawer"
import { MobileHostSetup } from "./mobile-host-setup"
import { hostPlace, hostSessions, needsHostSetup, resolveActiveMobileSession } from "./mobile-places"
import { MobileFilesScreen, MobileNewAgentDialog, MobileSettingsScreen, MobileVaultScreen } from "./mobile-screens"
import { useLeftEdgeSwipe } from "./mobile-viewport"

const MobileBotView = lazy(() => import("./mobile-bot-view").then((module) => ({ default: module.MobileBotView })))

export function MobileApp() {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [newAgentOpen, setNewAgentOpen] = useState(false)
  const [selectedKey, setSelectedKey] = useState<SessionKey | null>(null)
  const [settings, reloadSettings] = useSettings()
  const places = placesStore.use((state) => state.places)
  const allSessions = placesStore.use((state) => state.sessions)
  const workspaceActive = workspaceStore.use((state) => state.active)
  const view = viewStore.use((current) => current)

  const host = hostPlace(places)
  const sessions = useMemo(() => hostSessions(allSessions), [allSessions])
  const activeSession = useMemo(
    () => resolveActiveMobileSession(sessions, selectedKey ?? workspaceActive),
    [sessions, selectedKey, workspaceActive],
  )

  const openDrawer = useCallback(() => {
    setDrawerOpen(true)
  }, [])

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
  }, [])

  const selectSession = useCallback((entry: SessionEntry) => {
    setSelectedKey(entry.key)
    openSession(entry.agentKey, entry.key)
    viewStore.set("terminals")
  }, [])

  useLeftEdgeSwipe(!drawerOpen, openDrawer)

  const onboarding = needsHostSetup(places, settings) && view === "terminals"

  return (
    <div className="mobile-surface relative flex h-full w-full flex-col overflow-hidden bg-black text-white" data-mobile-app>
      {onboarding ? (
        <MobileHostSetup host={host} settings={settings} onSaved={reloadSettings} />
      ) : view === "terminals" ? (
        <MobileAgentView
          active={activeSession}
          host={host}
          sessions={sessions}
          onNewAgent={() => {
            setNewAgentOpen(true)
          }}
          onOpenDrawer={openDrawer}
          onOpenSettings={() => {
            viewStore.set("settings")
          }}
          onSelectSession={selectSession}
        />
      ) : view === "bots" ? (
        <Suspense fallback={<div className="flex-1 bg-black" />}>
          <MobileBotView onOpenDrawer={openDrawer} />
        </Suspense>
      ) : view === "files" ? (
        <MobileFilesScreen onOpenDrawer={openDrawer} />
      ) : view === "vault" ? (
        <MobileVaultScreen onOpenDrawer={openDrawer} />
      ) : (
        <MobileSettingsScreen host={host} settings={settings} onOpenDrawer={openDrawer} onSaved={reloadSettings} />
      )}

      <MobileDrawer
        activeSessionKey={activeSession?.key ?? null}
        open={drawerOpen}
        onClose={closeDrawer}
        onNewAgent={() => {
          setNewAgentOpen(true)
        }}
        onSelectSession={selectSession}
      />

      <MobileNewAgentDialog open={newAgentOpen} onOpenChange={setNewAgentOpen} />
      <CloseDialog />
      <BotDialogs />
      <QuickReplyDialog />
      <TimelineDialog />
    </div>
  )
}
