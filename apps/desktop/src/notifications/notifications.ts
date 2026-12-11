import { getCurrentWindow } from "@tauri-apps/api/window"
import {
  isPermissionGranted,
  onAction,
  registerActionTypes,
  requestPermission,
  type ActionPerformed,
} from "@tauri-apps/plugin-notification"
import * as v from "valibot"

import {
  notificationPermissionStatus,
  onNotificationAction,
  placeIdSchema,
  requestNativeNotificationPermission,
  showOsNotification,
  type OsNotification,
  type PlaceId,
} from "@/lib/ipc"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import { placesStore, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"

import { AGENT_ACTIONS, agentsToNotify, focusedSession, notificationOptions } from "./agent-changes"
import { avatarPng } from "./avatar-image"
import { openBotFromNotification, startBotNotifications } from "./bot-notifications"
import {
  normalizeNotificationPermission,
  notificationPermissionStore,
  notificationsEnabledStore,
  type ResolvedNotificationPermission,
} from "./notification-setting"
import { startPushNotifications } from "./push"
import { quickReplyStore } from "./targets"

const REPLY = "reply"
const DISMISS = "dismiss"
const MAX_TRACKED_NOTIFICATIONS = 200
const MAX_NOTIFICATION_ID = 2_147_483_647

const sessionExtraSchema = v.object({ key: v.string() })
const botExtraSchema = v.object({ kind: v.literal("bot"), place: placeIdSchema, bot: v.number() })

type NotificationTarget =
  | { kind: "session"; key: SessionKey }
  | { kind: "bot"; place: PlaceId; bot: number }

let lastNotificationId = 0
const sentTargets = new Map<number, NotificationTarget>()

function allocateNotificationId(target: NotificationTarget): number {
  lastNotificationId = lastNotificationId >= MAX_NOTIFICATION_ID ? 1 : lastNotificationId + 1
  sentTargets.set(lastNotificationId, target)
  if (sentTargets.size > MAX_TRACKED_NOTIFICATIONS) {
    const oldest = sentTargets.keys().next().value
    if (oldest !== undefined) sentTargets.delete(oldest)
  }
  return lastNotificationId
}

function targetFromExtra(rawExtra: unknown): NotificationTarget | null {
  const botExtra = v.safeParse(botExtraSchema, rawExtra)
  if (botExtra.success) return { kind: "bot", place: botExtra.output.place, bot: botExtra.output.bot }
  const sessionExtra = v.safeParse(sessionExtraSchema, rawExtra)
  if (sessionExtra.success) return { kind: "session", key: sessionExtra.output.key }
  return null
}

function targetForAction(performed: ActionPerformed): NotificationTarget | null {
  const target = targetFromExtra(performed.notification?.extra)
  if (target !== null) return target
  const id = performed.notification?.id
  if (typeof id === "number") return sentTargets.get(id) ?? null
  return null
}

async function focusWindow(mobile: boolean): Promise<void> {
  if (mobile) return
  const current = getCurrentWindow()
  await current.show()
  await current.unminimize()
  await current.setFocus()
}

async function bringForward(key: SessionKey, reply: boolean, mobile: boolean): Promise<void> {
  const entry = placesStore.get().sessions.get(key)
  if (!entry) return
  await focusWindow(mobile)
  openSession(entry.agentKey, entry.key)
  viewStore.set("terminals")
  if (reply && entry.session.running) quickReplyStore.set(entry.key)
}

async function bringBotForward(place: PlaceId, bot: number, mobile: boolean): Promise<void> {
  await focusWindow(mobile)
  openBotFromNotification(place, bot)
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

function startDomFocusTracker(onFocusChange?: (focused: boolean) => void): FocusTracker {
  let visible = typeof document === "undefined" ? true : document.visibilityState === "visible"
  const syncVisibility = () => {
    const next = typeof document === "undefined" ? true : document.visibilityState === "visible"
    if (next !== visible) {
      visible = next
      onFocusChange?.(visible)
    }
  }
  const onBlur = () => {
    if (!visible) return
    visible = false
    onFocusChange?.(false)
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

async function startFocusTracker(mobile: boolean, onFocusChange?: (focused: boolean) => void): Promise<FocusTracker> {
  if (mobile) return startDomFocusTracker(onFocusChange)
  try {
    const current = getCurrentWindow()
    let focused = await current.isFocused()
    const unlisten = await current.onFocusChanged(({ payload }) => {
      if (payload !== focused) {
        focused = payload
        onFocusChange?.(payload)
      }
    })
    return {
      isFocused: () => focused,
      dispose: unlisten,
    }
  } catch {
    return startDomFocusTracker(onFocusChange)
  }
}

function openTarget(target: NotificationTarget | null, actionId: string, mobile: boolean): void {
  if (target === null || actionId === DISMISS) return
  if (target.kind === "bot") {
    bringBotForward(target.place, target.bot, mobile).catch(report)
    return
  }
  bringForward(target.key, actionId === REPLY, mobile).catch(report)
}

async function registerNotificationActions(mobile: boolean): Promise<(() => void) | null> {
  try {
    await registerActionTypes([{ id: AGENT_ACTIONS, actions: [{ id: REPLY, title: "Reply", foreground: true }] }])
  } catch (error: unknown) {
    report(error)
  }
  const stops: (() => void)[] = []
  try {
    const listener = await onAction((performed) => {
      openTarget(targetForAction(performed), performed.actionId, mobile)
    })
    stops.push(() => {
      listener.unregister().catch(report)
    })
  } catch (error: unknown) {
    report(error)
  }
  try {
    stops.push(
      await onNotificationAction(({ actionId, extra }) => {
        openTarget(targetFromExtra(extra), actionId, mobile)
      }),
    )
  } catch (error: unknown) {
    report(error)
  }
  if (stops.length === 0) return null
  return () => {
    for (const stop of stops) stop()
  }
}

function deliverOsNotification(target: NotificationTarget, notification: Omit<OsNotification, "id">): void {
  showOsNotification({ ...notification, id: allocateNotificationId(target) }).catch(report)
}

export async function startNotifications(mobile = IS_MOBILE, mac = IS_MAC): Promise<() => void> {
  await syncInitialPermission(mobile, mac)
  const stopPush = await startPushNotifications(mobile)
  const focusListeners = new Set<(focused: boolean) => void>()
  const tracker = await startFocusTracker(mobile, (focused) => {
    for (const listener of focusListeners) listener(focused)
    if (!focused) return
    if (isNativeMacPermission(mobile, mac)) {
      refreshNotificationPermission(mobile, mac).catch(report)
      return
    }
    if (mobile && notificationsEnabledStore.get() && notificationPermissionStore.get() !== "default") {
      requestNotificationPermission(mobile, mac).catch(report)
    }
  })
  const stopActions = await registerNotificationActions(mobile)
  const canSendOsNotification = () => notificationsEnabledStore.get() && notificationPermissionStore.get() === "granted"
  const stopBotNotifications = startBotNotifications({
    isWindowFocused: () => tracker.isFocused(),
    canSendOsNotification,
    sendOsNotification: ({ place, bot, title, body, avatar }) => {
      deliverOsNotification(
        { kind: "bot", place, bot },
        {
          title,
          body,
          thread: `bot:${place}:${String(bot)}`,
          actionTypeId: null,
          extra: { kind: "bot", place, bot },
          avatarPng: avatarPng(avatar),
        },
      )
    },
    onFocusChangeSubscribe: (listener) => {
      focusListeners.add(listener)
      return () => {
        focusListeners.delete(listener)
      }
    },
  })
  let previous = placesStore.get().sessions
  const unsubscribe = placesStore.subscribe(() => {
    const next = placesStore.get().sessions
    const focused = focusedSession(workspaceStore.get(), viewStore.get(), tracker.isFocused(), mobile)
    const canNotify = canSendOsNotification()
    for (const entry of agentsToNotify(previous, next, focused, canNotify)) {
      deliverOsNotification({ kind: "session", key: entry.key }, notificationOptions(entry))
    }
    previous = next
  })
  return () => {
    unsubscribe()
    stopBotNotifications()
    tracker.dispose()
    stopActions?.()
    stopPush()
  }
}
