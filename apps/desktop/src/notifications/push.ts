import { addPluginListener, invoke, isTauri, type PluginListener } from "@tauri-apps/api/core"
import * as v from "valibot"

import {
  isLocalPlace,
  placeIdSchema,
  pushEnvironmentSchema,
  registerPushDevice,
  unregisterPushDevice,
  type PlaceId,
  type PushEnvironment,
} from "@/lib/ipc"
import { IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import { placesStore, sessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession } from "@/state/workspace"

import { syncActiveCall } from "@/bots/calls-store"

import { openBotFromNotification } from "./bot-notifications"
import { notificationPermissionStore, notificationsEnabledStore } from "./notification-setting"

const PLUGIN = "mango-push"

const pushTokenPayloadSchema = v.object({
  token: v.string(),
  environment: pushEnvironmentSchema,
  deviceName: v.optional(v.nullable(v.string()), null),
})

const pushRegistrationErrorSchema = v.object({
  message: v.string(),
})

const pushTapPayloadSchema = v.variant("kind", [
  v.object({
    kind: v.literal("agent"),
    place: placeIdSchema,
    session: v.number(),
  }),
  v.object({
    kind: v.literal("bot"),
    place: placeIdSchema,
    bot: v.number(),
  }),
  v.object({
    kind: v.literal("call"),
    place: placeIdSchema,
    bot: v.number(),
    callId: v.optional(v.nullable(v.string()), null),
    botName: v.optional(v.nullable(v.string()), null),
    reason: v.optional(v.nullable(v.string()), null),
  }),
])

export type PushTokenPayload = {
  token: string
  environment: PushEnvironment
  deviceName: string | null
}

export type PushTapPayload = v.InferOutput<typeof pushTapPayloadSchema>

function tokenKey(payload: PushTokenPayload): string {
  return `${payload.token}:${payload.environment}:${payload.deviceName ?? ""}`
}

function isPlaceConnected(place: PlaceId): boolean {
  return placesStore.get().places.some((entry) => entry.place === place && entry.status.kind === "connected")
}

function connectedRemotePlaces(): PlaceId[] {
  return placesStore
    .get()
    .places.filter((entry) => !isLocalPlace(entry.place) && entry.status.kind === "connected")
    .map((entry) => entry.place)
}

async function registerRemoteNotifications(): Promise<void> {
  await invoke(`plugin:${PLUGIN}|register_remote_notifications`)
}

async function getPushToken(): Promise<PushTokenPayload | null> {
  const raw: unknown = await invoke(`plugin:${PLUGIN}|get_push_token`)
  if (raw === null || raw === undefined) return null
  const parsed = v.safeParse(pushTokenPayloadSchema, raw)
  if (!parsed.success) return null
  return {
    token: parsed.output.token,
    environment: parsed.output.environment,
    deviceName: parsed.output.deviceName ?? null,
  }
}

async function getInitialPushNotification(): Promise<PushTapPayload | null> {
  const raw: unknown = await invoke(`plugin:${PLUGIN}|get_initial_push_notification`)
  if (raw === null || raw === undefined) return null
  const parsed = v.safeParse(pushTapPayloadSchema, raw)
  return parsed.success ? parsed.output : null
}

export async function startPushNotifications(mobile = IS_MOBILE): Promise<() => void> {
  if (!mobile || !isTauri()) return () => undefined

  const state: {
    active: boolean
    currentToken: PushTokenPayload | null
    registered: Map<PlaceId, { key: string; token: string }>
    pendingUnregisterToken: string | null
    remoteRequested: boolean
    pendingAgentTap: { place: PlaceId; session: number } | null
    syncChain: Promise<void>
  } = {
    active: true,
    currentToken: null,
    registered: new Map(),
    pendingUnregisterToken: null,
    remoteRequested: false,
    pendingAgentTap: null,
    syncChain: Promise.resolve(),
  }

  const tryResolvePendingAgentTap = () => {
    if (state.pendingAgentTap === null) return
    const key = sessionKey(state.pendingAgentTap.place, state.pendingAgentTap.session)
    const entry = placesStore.get().sessions.get(key)
    if (entry) {
      state.pendingAgentTap = null
      openSession(entry.agentKey, entry.key)
      viewStore.set("terminals")
      return
    }
    if (isPlaceConnected(state.pendingAgentTap.place)) {
      state.pendingAgentTap = null
    }
  }

  const routePushTap = (payload: PushTapPayload) => {
    if (payload.kind === "call") {
      state.pendingAgentTap = null
      openBotFromNotification(payload.place, payload.bot)
      void syncActiveCall(payload.place)
      return
    }
    if (payload.kind === "bot") {
      state.pendingAgentTap = null
      openBotFromNotification(payload.place, payload.bot)
      return
    }
    const key = sessionKey(payload.place, payload.session)
    const entry = placesStore.get().sessions.get(key)
    if (entry) {
      state.pendingAgentTap = null
      openSession(entry.agentKey, entry.key)
      viewStore.set("terminals")
      return
    }
    if (!isPlaceConnected(payload.place)) {
      state.pendingAgentTap = { place: payload.place, session: payload.session }
    }
  }

  const isActive = () => state.active

  const syncRegistration = async () => {
    if (!isActive()) return
    const enabled = notificationsEnabledStore.get()
    const granted = notificationPermissionStore.get() === "granted"
    const remotes = connectedRemotePlaces()
    const connected = new Set(remotes)

    for (const place of [...state.registered.keys()]) {
      if (!connected.has(place)) state.registered.delete(place)
    }

    if (!enabled) {
      state.remoteRequested = false
      const tokenToRemove = state.pendingUnregisterToken ?? state.currentToken?.token ?? null
      const results = await Promise.allSettled(
        remotes.map(async (place) => {
          const token = state.registered.get(place)?.token ?? tokenToRemove
          if (token === null) return
          await unregisterPushDevice(place, token)
          state.registered.delete(place)
        }),
      )
      for (const result of results) {
        if (result.status === "rejected") report(result.reason)
      }
      if (remotes.length > 0 && results.every((result) => result.status === "fulfilled")) {
        state.pendingUnregisterToken = null
      }
      return
    }

    if (!granted) {
      state.remoteRequested = false
      return
    }

    state.pendingUnregisterToken = null

    if (!state.remoteRequested) {
      state.remoteRequested = true
      await registerRemoteNotifications()
    }

    if (!isActive() || state.currentToken === null) return

    const token = state.currentToken
    const nextKey = tokenKey(token)
    await Promise.all(
      remotes.map(async (place) => {
        if (state.registered.get(place)?.key === nextKey) return
        try {
          await registerPushDevice(place, token.token, token.environment, token.deviceName)
          state.registered.set(place, { key: nextKey, token: token.token })
        } catch (error: unknown) {
          report(error)
        }
      }),
    )
  }

  const enqueueSync = () => {
    state.syncChain = state.syncChain.then(syncRegistration).catch(report)
  }

  const listeners: PluginListener[] = []

  try {
    listeners.push(
      await addPluginListener<unknown>(PLUGIN, "pushToken", (raw) => {
        const parsed = v.safeParse(pushTokenPayloadSchema, raw)
        if (!parsed.success) return
        state.currentToken = {
          token: parsed.output.token,
          environment: parsed.output.environment,
          deviceName: parsed.output.deviceName ?? null,
        }
        enqueueSync()
      }),
    )
  } catch (error: unknown) {
    report(error)
  }

  try {
    listeners.push(
      await addPluginListener<unknown>(PLUGIN, "pushRegistrationError", (raw) => {
        const parsed = v.safeParse(pushRegistrationErrorSchema, raw)
        if (parsed.success) report(new Error(parsed.output.message))
      }),
    )
  } catch (error: unknown) {
    report(error)
  }

  try {
    listeners.push(
      await addPluginListener<unknown>(PLUGIN, "pushNotificationTapped", (raw) => {
        const parsed = v.safeParse(pushTapPayloadSchema, raw)
        if (parsed.success) routePushTap(parsed.output)
      }),
    )
  } catch (error: unknown) {
    report(error)
  }

  const unsubscribePlaces = placesStore.subscribe(() => {
    tryResolvePendingAgentTap()
    const connected = new Set(connectedRemotePlaces())
    for (const place of [...state.registered.keys()]) {
      if (!connected.has(place)) state.registered.delete(place)
    }
    enqueueSync()
  })

  const unsubscribePermission = notificationPermissionStore.subscribe(() => {
    enqueueSync()
  })

  const unsubscribeEnabled = notificationsEnabledStore.subscribe(() => {
    if (notificationsEnabledStore.get()) {
      state.pendingUnregisterToken = null
    } else if (state.currentToken !== null) {
      state.pendingUnregisterToken = state.currentToken.token
    }
    enqueueSync()
  })

  try {
    const existingToken = await getPushToken()
    if (existingToken !== null && state.currentToken === null) {
      state.currentToken = existingToken
    }
  } catch (error: unknown) {
    report(error)
  }

  try {
    const initialTap = await getInitialPushNotification()
    if (initialTap !== null) {
      routePushTap(initialTap)
    }
  } catch (error: unknown) {
    report(error)
  }

  enqueueSync()
  await state.syncChain

  return () => {
    state.active = false
    unsubscribePlaces()
    unsubscribePermission()
    unsubscribeEnabled()
    for (const listener of listeners) {
      listener.unregister().catch(report)
    }
  }
}