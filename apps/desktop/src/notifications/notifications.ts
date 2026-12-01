import { getCurrentWindow } from "@tauri-apps/api/window"
import {
  isPermissionGranted,
  onAction,
  registerActionTypes,
  requestPermission,
  sendNotification,
  type ActionPerformed,
} from "@tauri-apps/plugin-notification"
import * as v from "valibot"

import { notificationPermissionStatus, requestNativeNotificationPermission } from "@/lib/ipc"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import { placesStore, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"

import { AGENT_ACTIONS, agentsToNotify, focusedSession, notificationOptions } from "./agent-changes"
import {
  normalizeNotificationPermission,
  notificationPermissionStore,
  notificationsEnabledStore,
  type ResolvedNotificationPermission,
} from "./notification-setting"
import { quickReplyStore } from "./targets"

const REPLY = "reply"
const DISMISS = "dismiss"
const MAX_TRACKED_NOTIFICATIONS = 200
const MAX_NOTIFICATION_ID = 2_147_483_647

const extraSchema = v.object({ key: v.string() })

let lastNotificationId = 0
const sentSessionKeys = new Map<number, SessionKey>()

function allocateNotificationId(key: SessionKey): number {
  lastNotificationId = lastNotificationId >= MAX_NOTIFICATION_ID ? 1 : lastNotificationId + 1
  sentSessionKeys.set(lastNotificationId, key)
  if (sentSessionKeys.size > MAX_TRACKED_NOTIFICATIONS) {
    const oldest = sentSessionKeys.keys().next().value
    if (oldest !== undefined) sentSessionKeys.delete(oldest)
  }
  return lastNotificationId
}

function sessionKeyForAction(performed: ActionPerformed): SessionKey | null {
  const extra = v.safeParse(extraSchema, performed.notification?.extra)
  if (extra.success) return extra.output.key
  const id = performed.notification?.id
  if (typeof id === "number") return sentSessionKeys.get(id) ?? null
  return null
}

async function bringForward(key: SessionKey, reply: boolean, mobile: boolean): Promise<void> {
  const entry = placesStore.get().sessions.get(key)
  if (!entry) return
  if (!mobile) {
    const current = getCurrentWindow()
    await current.show()
    await current.unminimize()
    await current.setFocus()
  }
  openSession(entry.agentKey, entry.key)
  viewStore.set("terminals")
  if (reply && entry.session.running) quickReplyStore.set(entry.key)
}

function isNativeMacPermission(mobile: boolean, mac: boolean): boolean {
  return !mobile && mac
}

export async function refreshNotificationPermission(
  mobile = IS_MOBILE,
  mac = IS_MAC,
): Promise<ResolvedNotificationPermission> {
  if (isNativeMacPermission(mobile, mac)) {
    const status = await notificationPermissionStatus()
    notificationPermissionStore.set(status)
    return status
  }
  const granted: unknown = await isPermissionGranted()
  const status: ResolvedNotificationPermission = granted === true ? "granted" : granted === false ? "denied" : "default"
  notificationPermissionStore.set(status)
  return status
}

export async function requestNotificationPermission(
  mobile = IS_MOBILE,
  mac = IS_MAC,
): Promise<ResolvedNotificationPermission> {
  if (isNativeMacPermission(mobile, mac)) {
    const status = await requestNativeNotificationPermission()
    notificationPermissionStore.set(status)
    return status
  }
  const permission = await requestPermission()
  const status = normalizeNotificationPermission(permission)
  notificationPermissionStore.set(status)
  return status
}

async function syncInitialPermission(mobile: boolean, mac: boolean): Promise<void> {
  try {
    const status = await refreshNotificationPermission(mobile, mac)
    if (status === "default" && notificationsEnabledStore.get()) {
      await requestNotificationPermission(mobile, mac)
    }
  } catch (error: unknown) {
    report(error)
  }
}

type FocusTracker = {
  isFocused: () => boolean
  dispose: () => void
}

async function startFocusTracker(mobile: boolean, onVisible?: () => void): Promise<FocusTracker> {
  if (mobile) {
    let visible = typeof document === "undefined" ? true : document.visibilityState === "visible"
    const syncVisibility = () => {
      const next = typeof document === "undefined" ? true : document.visibilityState === "visible"
      const becameVisible = !visible && next
      visible = next
      if (becameVisible) onVisible?.()
    }
    const onBlur = () => {
      visible = false
    }
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", syncVisibility)
    if (typeof window !== "undefined") {
      window.addEventListener("focus", syncVisibility)
      window.addEventListener("blur", onBlur)
    }
    return {
      isFocused: () => visible,
      dispose: () => {
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", syncVisibility)
        if (typeof window !== "undefined") {
          window.removeEventListener("focus", syncVisibility)
          window.removeEventListener("blur", onBlur)
        }
      },
    }
  }
  const current = getCurrentWindow()
  let focused = await current.isFocused()
  const unlisten = await current.onFocusChanged(({ payload }) => {
    const becameFocused = !focused && payload
    focused = payload
    if (becameFocused) onVisible?.()
  })
  return {
    isFocused: () => focused,
    dispose: unlisten,
  }
}

async function registerNotificationActions(mobile: boolean): Promise<(() => void) | null> {
  try {
    await registerActionTypes([{ id: AGENT_ACTIONS, actions: [{ id: REPLY, title: "Reply", foreground: true }] }])
  } catch (error: unknown) {
    report(error)
  }
  try {
    const listener = await onAction((performed) => {
      if (performed.actionId === DISMISS) return
      const key = sessionKeyForAction(performed)
      if (key === null) return
      bringForward(key, performed.actionId === REPLY, mobile).catch(report)
    })
    return () => {
      listener.unregister().catch(report)
    }
  } catch (error: unknown) {
    report(error)
    return null
  }
}

export async function startNotifications(mobile = IS_MOBILE, mac = IS_MAC): Promise<() => void> {
  await syncInitialPermission(mobile, mac)
  const tracker = await startFocusTracker(mobile, () => {
    if (isNativeMacPermission(mobile, mac)) {
      refreshNotificationPermission(mobile, mac).catch(report)
      return
    }
    if (mobile && notificationsEnabledStore.get() && notificationPermissionStore.get() !== "default") {
      requestNotificationPermission(mobile, mac).catch(report)
    }
  })
  const stopActions = await registerNotificationActions(mobile)
  let previous = placesStore.get().sessions
  const unsubscribe = placesStore.subscribe(() => {
    const next = placesStore.get().sessions
    const focused = focusedSession(workspaceStore.get(), viewStore.get(), tracker.isFocused(), mobile)
    const canNotify = notificationsEnabledStore.get() && notificationPermissionStore.get() === "granted"
    for (const entry of agentsToNotify(previous, next, focused, canNotify)) {
      const id = allocateNotificationId(entry.key)
      sendNotification({ ...notificationOptions(entry), id })
    }
    previous = next
  })
  return () => {
    unsubscribe()
    tracker.dispose()
    stopActions?.()
  }
}
