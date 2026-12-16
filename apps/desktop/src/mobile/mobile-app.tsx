import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react"

import { BotDialogs } from "@/bots/bot-dialogs"
import { botWorkerStore } from "@/bots/store"
import { CloseDialog } from "@/dialogs/close-dialog"
import { BotNotificationToasts } from "@/notifications/bot-toast"
import { QuickReplyDialog } from "@/notifications/quick-reply-dialog"
import { quickReplyStore, timelineStore } from "@/notifications/targets"
import { setAppForeground } from "@/lib/ipc"
import { report } from "@/lib/report"
import { useSettings } from "@/settings/use-settings"
import { closeRequestStore } from "@/state/close-confirmation"
import { newTerminalStore } from "@/state/new-session"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"
import { TaskDialog } from "@/tasks/task-dialog"
import { TimelineDialog } from "@/timeline/timeline-dialog"

import { MobileAgentView } from "./mobile-agent-view"
import { useAndroidBackButton } from "./mobile-back"
import { MobileCompatibilityNotice } from "./mobile-compatibility-notice"
import { MobileDrawer } from "./mobile-drawer"
import { MobileHostSetup } from "./mobile-host-setup"
import { useIsTabletLayout } from "./mobile-layout"
import {
  needsHostSetup,
  primaryRemotePlace,
  remotePlaces,
  remoteSessions,
  resolveActiveMobileSession,
  workspaceSelectedKey,
} from "./mobile-places"
import { subscribeNetworkRecovery } from "./mobile-reconnect"
import { MobileNewSessionDialog, MobileSettingsScreen, MobileVaultScreen } from "./mobile-screens"
import { MobileTasksView } from "./mobile-tasks-view"
import { useStartupBotRestore } from "./mobile-startup"
import { useLeftEdgeSwipe, useMobileViewportLock } from "./mobile-viewport"

const MobileBotView = lazy(() => import("./mobile-bot-view").then((module) => ({ default: module.MobileBotView })))
const MobileAppsView = lazy(() => import("@/apps/mobile-apps-view"))
const MobileDesignView = lazy(() => import("@/design/mobile-design-view"))

export function MobileApp() {
  const tablet = useIsTabletLayout()
  const [drawerState, setDrawerOpen] = useState(false)
  const [railOpen, setRailOpen] = useState(true)
  const drawerOpen = drawerState && !tablet
  const newTerminal = newTerminalStore.use((current) => current)
  const workerRequest = botWorkerStore.use((current) => current)
  const [selection, setSelection] = useState<{ key: SessionKey; workspaceKey: SessionKey | null } | null>(null)
  const [settings, reloadSettings] = useSettings()
  const places = placesStore.use((state) => state.places)
  const allSessions = placesStore.use((state) => state.sessions)
  const workspaceKey = workspaceStore.use(workspaceSelectedKey)
  const closeOpen = closeRequestStore.use((request) => request !== null)
  const timelineOpen = timelineStore.use((target) => target !== null)
  const quickReplyOpen = quickReplyStore.use((target) => target !== null)
  const restoring = useStartupBotRestore(places, settings)
  const view = viewStore.use((current) => current)

  const remotes = useMemo(() => remotePlaces(places), [places])
  const host = primaryRemotePlace(remotes)
  const sessions = useMemo(() => remoteSessions(allSessions), [allSessions])
  const requestedKey = selection !== null && selection.workspaceKey === workspaceKey ? selection.key : workspaceKey
  const activeSession = useMemo(() => resolveActiveMobileSession(sessions, requestedKey), [sessions, requestedKey])
  const terminalCovered = drawerOpen || newTerminal || workerRequest !== null || closeOpen || timelineOpen || quickReplyOpen

  const openDrawer = useCallback(() => {
    if (tablet) setRailOpen((open) => !open)
    else setDrawerOpen(true)
  }, [tablet])

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
  }, [])

  const toggleRail = useCallback(() => {
    setRailOpen((open) => !open)
  }, [])

  const selectSession = useCallback((entry: SessionEntry) => {
    openSession(entry.agentKey, entry.key)
    setSelection({ key: entry.key, workspaceKey: workspaceSelectedKey(workspaceStore.get()) })
    viewStore.set("terminals")
  }, [])

  useEffect(() => subscribeNetworkRecovery(() => placesStore.get().places), [])

  useEffect(() => {
    let stop: (() => void) | null = null
    let active = true
    void import("@/widgets/home-screen").then((module) => {
      if (active) stop = module.startHomeScreenWidgets()
    })
    return () => {
      active = false
      stop?.()
    }
  }, [])

  useMobileViewportLock()
  useLeftEdgeSwipe(!drawerOpen && !tablet, openDrawer)
  useAndroidBackButton()

  useEffect(() => {
    let lastActive = document.visibilityState !== "hidden"
    const sync = (active: boolean) => {
      if (active === lastActive) return
      lastActive = active
      setAppForeground(active).catch(report)
    }
    const onVisibility = () => {
      sync(document.visibilityState !== "hidden")
    }
    const onHide = () => {
      sync(false)
    }
    setAppForeground(lastActive).catch(report)
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", onHide)
    window.addEventListener("pageshow", onVisibility)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", onHide)
      window.removeEventListener("pageshow", onVisibility)
    }
  }, [])

  const onboarding = needsHostSetup(places, settings) && view === "terminals"

  return (
    <div className="mobile-surface relative flex h-full w-full flex-col overflow-hidden bg-background-full text-text-primary" data-mobile-app>
      <div className="flex min-h-0 flex-1" data-mobile-layout={tablet ? "tablet" : "phone"}>
        <MobileDrawer
          activeSessionKey={activeSession?.key ?? null}
          hostConfigured={settings === null || settings.hosts.length > 0 || settings.host !== null}
          open={tablet ? railOpen && !onboarding : drawerOpen}
          places={remotes}
          rail={tablet}
          sessions={sessions}
          onClose={tablet ? toggleRail : closeDrawer}
          onSelectSession={selectSession}
        />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {onboarding ? (
            <MobileHostSetup host={host} settings={settings} onSaved={reloadSettings} />
          ) : view === "terminals" ? (
            <MobileAgentView
              active={activeSession}
              places={remotes}
              resizePaused={terminalCovered}
              sessions={sessions}
              onOpenDrawer={openDrawer}
              onOpenSettings={() => {
                viewStore.set("settings")
              }}
              onSelectSession={selectSession}
            />
          ) : view === "bots" ? (
            <Suspense fallback={<div className="flex-1 bg-background-full" />}>
              <MobileBotView restoring={restoring} onOpenDrawer={openDrawer} />
            </Suspense>
          ) : view === "tasks" ? (
            <MobileTasksView places={remotes} onOpenDrawer={openDrawer} onSelectSession={selectSession} />
          ) : view === "apps" ? (
            <Suspense fallback={<div className="flex-1 bg-background-full" />}>
              <MobileAppsView places={remotes} onOpenDrawer={openDrawer} />
            </Suspense>
          ) : view === "design" ? (
            <Suspense fallback={<div className="flex-1 bg-background-full" />}>
              <MobileDesignView onOpenDrawer={openDrawer} />
            </Suspense>
          ) : view === "vault" ? (
            <MobileVaultScreen onOpenDrawer={openDrawer} />
          ) : (
            <MobileSettingsScreen places={remotes} settings={settings} onOpenDrawer={openDrawer} onSaved={reloadSettings} />
          )}
        </main>
      </div>

      <MobileNewSessionDialog
        open={newTerminal || workerRequest !== null}
        worker={workerRequest === null ? null : { place: workerRequest.place, bot: workerRequest.bot.id }}
        onOpenChange={(open) => {
          if (open) return
          newTerminalStore.set(false)
          botWorkerStore.set(null)
        }}
      />
      <CloseDialog />
      <BotDialogs />
      <TaskDialog />
      <MobileCompatibilityNotice places={remotes} />
      <BotNotificationToasts className="mobile-safe-top fixed inset-x-3 top-2 z-40" />
      <QuickReplyDialog />
      <TimelineDialog />
    </div>
  )
}
