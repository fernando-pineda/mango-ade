import * as v from "valibot"

import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"

const STORAGE_KEY = "mango.notifications.v1"

const settingSchema = v.object({ enabled: v.boolean() })

export const notificationsEnabledStore = createStore<boolean>(
  loadStored(STORAGE_KEY, settingSchema, { enabled: true }).enabled,
  (enabled) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled }))
  },
)
