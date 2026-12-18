import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { shownBotStore } from "@/bots/store"
import type { PlaceId, PlaceSnapshot, Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore } from "@/state/view"
import { workspaceStore } from "@/state/workspace"

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn<() => boolean>(),
  invoke: vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  addPluginListener: vi.fn<
    (plugin: string, event: string, cb: (payload: unknown) => void) => Promise<{ unregister: () => Promise<void> }>
  >(),
  registerPushDevice: vi.fn<
    (place: PlaceId, token: string, environment: "sandbox" | "production", deviceName: string | null) => Promise<boolean>
  >(),
  unregisterPushDevice: vi.fn<(place: PlaceId, token: string) => Promise<boolean>>(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: mocks.isTauri,
  invoke: mocks.invoke,
  addPluginListener: mocks.addPluginListener,
}))

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  return {
    ...actual,
    registerPushDevice: mocks.registerPushDevice,
    unregisterPushDevice: mocks.unregisterPushDevice,
  }
})

import { notificationPermissionStore, notificationsEnabledStore } from "./notification-setting"
import { startPushNotifications } from "./push"

function makeEntry(id: number, parent: number | null = null): SessionEntry {
  return {
    key: `host:${String(id)}`,
    place: "host",
    placeLabel: "vps",
    parentKey: parent === null ? null : `host:${String(parent)}`,
    agentKey: `host:${String(parent ?? id)}`,
    session: {
      id,
      parent,
      name: `agent-${String(id)}`,
      cwd: `/srv/agent-${String(id)}`,
      state: "waiting",
      statusText: null,
      lastActivityMs: 0,
      program: null,
      running: true,
      mobileViewing: false,
      ownerBot: null,
    } satisfies Session,
  }
}

function setHostState(connected: boolean, ...entries: SessionEntry[]) {
  const hostSnapshot: PlaceSnapshot = {
    place: "host",
    label: "vps",
    status: connected
      ? { kind: "connected", daemonVersion: "1.3.1", display: false }
      : { kind: "unreachable", reason: "offline" },
    sessions: entries.map((entry) => entry.session),
  }
  placesStore.set({
    places: [hostSnapshot],
    sessions: new Map(entries.map((entry) => [entry.key, entry])),
    displays: new Set(),
  })
}

describe("iOS push notifications", () => {
  let stop: (() => void) | null = null
  let listeners: Map<string, (payload: unknown) => void>
  let unregisterSpies: ReturnType<typeof vi.fn<() => Promise<void>>>[]

  beforeEach(() => {
    vi.clearAllMocks()
    stop = null
    listeners = new Map()
    unregisterSpies = []

    mocks.isTauri.mockReturnValue(true)
    mocks.registerPushDevice.mockResolvedValue(true)
    mocks.unregisterPushDevice.mockResolvedValue(true)
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") return Promise.resolve(null)
      if (cmd === "plugin:mango-push|get_initial_push_notification") return Promise.resolve(null)
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    mocks.addPluginListener.mockImplementation((_plugin, event, cb) => {
      listeners.set(event, cb)
      const unregister = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      unregisterSpies.push(unregister)
      return Promise.resolve({ unregister })
    })

    notificationsEnabledStore.set(true)
    notificationPermissionStore.set("granted")
    shownBotStore.set(null)
    viewStore.set("terminals")
    workspaceStore.set({
      pinned: [],
      pinnedBots: [],
      sidebarOrder: [],
      collapsed: [],
      seen: {},
      layouts: {},
      tabs: {},
      active: null,
    })
    setHostState(false)
  })

  afterEach(() => {
    stop?.()
    stop = null
  })

  it("is a no-op on desktop", async () => {
    stop = await startPushNotifications(false)

    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.addPluginListener).not.toHaveBeenCalled()
    expect(mocks.registerPushDevice).not.toHaveBeenCalled()
  })

  it("is a no-op on Android, where APNs does not exist", async () => {
    stop = await startPushNotifications(true, true)

    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.addPluginListener).not.toHaveBeenCalled()
    expect(mocks.registerPushDevice).not.toHaveBeenCalled()
  })

  it("registers APNs token when Host connects, re-registers on rotation, and unregisters when disabled", async () => {
    stop = await startPushNotifications(true)

    expect(mocks.invoke).toHaveBeenCalledWith("plugin:mango-push|register_remote_notifications")
    expect(mocks.registerPushDevice).not.toHaveBeenCalled()

    listeners.get("pushToken")?.({
      token: "aa11bb22",
      environment: "production",
      deviceName: "Fernando iPhone",
    })
    expect(mocks.registerPushDevice).not.toHaveBeenCalled()

    setHostState(true, makeEntry(1))
    await vi.waitFor(() => {
      expect(mocks.registerPushDevice).toHaveBeenCalledWith("host", "aa11bb22", "production", "Fernando iPhone")
    })

    listeners.get("pushToken")?.({
      token: "cc33dd44",
      environment: "production",
      deviceName: "Fernando iPhone",
    })
    await vi.waitFor(() => {
      expect(mocks.registerPushDevice).toHaveBeenCalledWith("host", "cc33dd44", "production", "Fernando iPhone")
    })

    notificationsEnabledStore.set(false)
    await vi.waitFor(() => {
      expect(mocks.unregisterPushDevice).toHaveBeenCalledWith("host", "cc33dd44")
    })

    notificationsEnabledStore.set(true)
    await vi.waitFor(() => {
      expect(mocks.registerPushDevice).toHaveBeenCalledTimes(3)
    })
  })

  it("waits for permission grant before calling registerRemoteNotifications", async () => {
    notificationPermissionStore.set("default")
    setHostState(true, makeEntry(1))

    stop = await startPushNotifications(true)
    expect(mocks.invoke).not.toHaveBeenCalledWith("plugin:mango-push|register_remote_notifications")

    notificationPermissionStore.set("granted")
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("plugin:mango-push|register_remote_notifications")
    })
  })

  it("re-registers token after Host reconnects", async () => {
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") {
        return Promise.resolve({ token: "tok-1", environment: "sandbox", deviceName: null })
      }
      if (cmd === "plugin:mango-push|get_initial_push_notification") return Promise.resolve(null)
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    setHostState(true)

    stop = await startPushNotifications(true)
    expect(mocks.registerPushDevice).toHaveBeenCalledTimes(1)
    expect(mocks.registerPushDevice).toHaveBeenCalledWith("host", "tok-1", "sandbox", null)

    setHostState(false)
    setHostState(true)
    await vi.waitFor(() => {
      expect(mocks.registerPushDevice).toHaveBeenCalledTimes(2)
    })
  })

  it("routes warm pushNotificationTapped for both agent and bot payloads", async () => {
    setHostState(true, makeEntry(42, 10), makeEntry(10, null))
    viewStore.set("bots")

    stop = await startPushNotifications(true)

    listeners.get("pushNotificationTapped")?.({
      kind: "agent",
      place: "host",
      session: 42,
      bot: null,
    })

    expect(viewStore.get()).toBe("terminals")
    expect(workspaceStore.get().active).toBe("host:10")
    expect(workspaceStore.get().layouts["host:10"]?.layout).toMatchObject({ kind: "pane", session: "host:42" })

    listeners.get("pushNotificationTapped")?.({
      kind: "bot",
      place: "host",
      session: null,
      bot: 7,
    })

    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 7 })
  })

  it("routes cold-launch getInitialPushNotification for agent once Host sessions load", async () => {
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") return Promise.resolve(null)
      if (cmd === "plugin:mango-push|get_initial_push_notification") {
        return Promise.resolve({ kind: "agent", place: "host", session: 99, bot: null })
      }
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    viewStore.set("bots")

    stop = await startPushNotifications(true)
    expect(viewStore.get()).toBe("bots")

    setHostState(true, makeEntry(99))
    expect(viewStore.get()).toBe("terminals")
    expect(workspaceStore.get().active).toBe("host:99")
    expect(workspaceStore.get().layouts["host:99"]?.layout).toMatchObject({ kind: "pane", session: "host:99" })
  })

  it("routes cold-launch getInitialPushNotification for bot immediately", async () => {
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") return Promise.resolve(null)
      if (cmd === "plugin:mango-push|get_initial_push_notification") {
        return Promise.resolve({ kind: "bot", place: "host", session: null, bot: 15 })
      }
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    viewStore.set("terminals")

    stop = await startPushNotifications(true)
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 15 })
  })

  it("unregisters all plugin listeners on cleanup", async () => {
    stop = await startPushNotifications(true)
    expect(unregisterSpies).toHaveLength(3)

    stop()
    stop = null

    for (const spy of unregisterSpies) {
      expect(spy).toHaveBeenCalledTimes(1)
    }
  })

  it("registers the APNs token on every connected remote place", async () => {
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") {
        return Promise.resolve({ token: "tok-multi", environment: "sandbox", deviceName: null })
      }
      if (cmd === "plugin:mango-push|get_initial_push_notification") return Promise.resolve(null)
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    placesStore.set({
      places: [
        {
          place: "host",
          label: "vps",
          status: { kind: "connected", daemonVersion: "1.3.1", display: false },
          sessions: [],
        },
        {
          place: "mac",
          label: "Mac",
          status: { kind: "connected", daemonVersion: "1.3.1", display: false },
          sessions: [],
        },
        {
          place: "local",
          label: "this mac",
          status: { kind: "connected", daemonVersion: "1.3.1", display: false },
          sessions: [],
        },
      ],
      sessions: new Map(),
      displays: new Set(),
    })

    stop = await startPushNotifications(true)
    await vi.waitFor(() => {
      expect(mocks.registerPushDevice).toHaveBeenCalledWith("host", "tok-multi", "sandbox", null)
      expect(mocks.registerPushDevice).toHaveBeenCalledWith("mac", "tok-multi", "sandbox", null)
    })
    expect(mocks.registerPushDevice).toHaveBeenCalledTimes(2)
  })

  it("registers the other remote places when one machine rejects the APNs token", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.invoke.mockImplementation((cmd) => {
      if (cmd === "plugin:mango-push|register_remote_notifications") return Promise.resolve(undefined)
      if (cmd === "plugin:mango-push|get_push_token") {
        return Promise.resolve({ token: "tok-multi", environment: "sandbox", deviceName: null })
      }
      if (cmd === "plugin:mango-push|get_initial_push_notification") return Promise.resolve(null)
      return Promise.reject(new Error(`unexpected command ${cmd}`))
    })
    mocks.registerPushDevice.mockImplementation((place) => {
      if (place === "host") return Promise.reject(new Error("push unsupported"))
      return Promise.resolve(true)
    })
    placesStore.set({
      places: [
        {
          place: "host",
          label: "vps",
          status: { kind: "connected", daemonVersion: "1.3.1", display: false },
          sessions: [],
        },
        {
          place: "mac",
          label: "Mac",
          status: { kind: "connected", daemonVersion: "1.3.1", display: false },
          sessions: [],
        },
      ],
      sessions: new Map(),
      displays: new Set(),
    })

    try {
      stop = await startPushNotifications(true)
      await vi.waitFor(() => {
        expect(mocks.registerPushDevice).toHaveBeenCalledWith("host", "tok-multi", "sandbox", null)
        expect(mocks.registerPushDevice).toHaveBeenCalledWith("mac", "tok-multi", "sandbox", null)
      })

      notificationPermissionStore.set("denied")
      notificationPermissionStore.set("granted")
      await vi.waitFor(() => {
        expect(
          mocks.registerPushDevice.mock.calls.filter(([place]) => place === "host").length,
        ).toBeGreaterThanOrEqual(2)
      })
      expect(mocks.registerPushDevice.mock.calls.filter(([place]) => place === "mac")).toHaveLength(1)
    } finally {
      consoleError.mockRestore()
    }
  })
})