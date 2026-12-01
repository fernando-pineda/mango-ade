import * as v from "valibot"

import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"

const STORAGE_KEY = "mango.notifications.v1"

const settingSchema = v.object({ enabled: v.boolean() })

export type NotificationPermissionStatus = "unknown" | "default" | "granted" | "denied"

export type ResolvedNotificationPermission = Exclude<NotificationPermissionStatus, "unknown">

export function normalizeNotificationPermission(value: string): ResolvedNotificationPermission {
  if (value === "granted") return "granted"
  if (value === "denied") return "denied"
  return "default"
}

export const notificationsEnabledStore = createStore<boolean>(
  loadStored(STORAGE_KEY, settingSchema, { enabled: true }).enabled,
  (enabled) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled }))
  },
)

export const notificationPermissionStore = createStore<NotificationPermissionStatus>("unknown")
