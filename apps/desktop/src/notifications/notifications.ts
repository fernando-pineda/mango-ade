import { getCurrentWindow } from "@tauri-apps/api/window"
import { onAction, registerActionTypes, sendNotification } from "@tauri-apps/plugin-notification"
import * as v from "valibot"

import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"

import { AGENT_ACTIONS, agentsToNotify, focusedSession, notificationOptions } from "./agent-changes"
import { notificationsEnabledStore } from "./notification-setting"
import { quickReplyStore } from "./targets"

const REPLY = "reply"

const extraSchema = v.object({ key: v.string() })

async function bringForward(key: string, reply: boolean) {
  const entry = placesStore.get().sessions.get(key)
  if (!entry) return
  const window = getCurrentWindow()
  await window.show()
  await window.unminimize()
  await window.setFocus()
  openSession(entry.agentKey, entry.key)
  if (reply && entry.session.running) quickReplyStore.set(entry.key)
}

export async function startNotifications(): Promise<void> {
  const window = getCurrentWindow()
  let windowFocused = await window.isFocused()
  await window.onFocusChanged(({ payload }) => {
    windowFocused = payload
  })
  await registerActionTypes([{ id: AGENT_ACTIONS, actions: [{ id: REPLY, title: "Reply" }] }])
  await onAction((performed) => {
    const extra = v.safeParse(extraSchema, performed.notification?.extra)
    if (!extra.success) return
    bringForward(extra.output.key, performed.actionId === REPLY).catch((error: unknown) => {
      console.error(error)
    })
  })
  let previous = placesStore.get().sessions
  placesStore.subscribe(() => {
    const next = placesStore.get().sessions
    const focused = focusedSession(workspaceStore.get(), viewStore.get(), windowFocused)
    for (const entry of agentsToNotify(previous, next, focused, notificationsEnabledStore.get())) {
      sendNotification(notificationOptions(entry))
    }
    previous = next
  })
}
