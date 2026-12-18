import type { ActionPerformed } from "@tauri-apps/plugin-notification"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { receiveReport } from "@/bots/chat-store"
import { botsStore, shownBotStore } from "@/bots/store"
import type { NotificationAction, OsNotification } from "@/lib/ipc"

import type { Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"
import { viewStore } from "@/state/view"

const mocks = vi.hoisted(() => ({
  isPermissionGranted: vi.fn<() => Promise<boolean | null>>(),
  requestPermission: vi.fn<() => Promise<string>>(),
  showOsNotification: vi.fn<(notification: OsNotification) => Promise<void>>(),
  onNotificationAction: vi.fn<(handler: (action: NotificationAction) => void) => Promise<() => void>>(),
  onAction: vi.fn<(cb: (performed: ActionPerformed) => void) => Promise<{ unregister: () => Promise<void> }>>(),
  getCurrentWindow: vi.fn(),
  notificationPermissionStatus: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
  requestNativeNotificationPermission: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
}))

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: mocks.isPermissionGranted,
  requestPermission: mocks.requestPermission,
  onAction: mocks.onAction,
}))

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: mocks.getCurrentWindow,
}))

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  return {
    ...actual,
    notificationPermissionStatus: mocks.notificationPermissionStatus,
    requestNativeNotificationPermission: mocks.requestNativeNotificationPermission,
    showOsNotification: mocks.showOsNotification,
    onNotificationAction: mocks.onNotificationAction,
  }
})

vi.mock("./avatar-image", () => ({ avatarPng: () => null }))

import { botToastsStore, clearBotToasts } from "./bot-notifications"
import {
  normalizeNotificationPermission,
  notificationPermissionStore,
  notificationsEnabledStore,
} from "./notification-setting"
import { refreshNotificationPermission, requestNotificationPermission, startNotifications } from "./notifications"

function makeEntry(id: number, state: Session["state"], parent: number | null = null): SessionEntry {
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
      state,
      statusText: null,
      lastActivityMs: 0,
      program: null,
      running: true,
      mobileViewing: false,
      ownerBot: null,
    },
  }
}

function setSessions(...entries: SessionEntry[]) {
  placesStore.set({
    places: [{ place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1.2.0", display: false }, sessions: [] }],
    sessions: new Map(entries.map((entry) => [entry.key, entry])),
    displays: new Set(),
  })
}

function setBot(id: number, name: string) {
  botsStore.set(
    new Map([
      [
        "host",
        {
          bots: [
            {
              bot: {
                id,
                spec: { name, avatar: { shape: "circle", color: "#ff6a1a" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" },
              },
              replying: false,
            },
          ],
          providers: null,
          error: null,
          providersError: null,
        },
      ],
    ]),
  )
}

function notice(bot: number, detail: string | null = null) {
  receiveReport({ type: "notified", place: "host", bot, outcome: "finished", detail })
}

function installVisibilityEnvironment(initial: "visible" | "hidden" = "visible") {
  let visibilityState = initial
  const docTarget = new EventTarget()
  const winTarget = new EventTarget()
  Object.defineProperty(docTarget, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  })
  const fakeDocument = docTarget
  vi.stubGlobal("document", fakeDocument)
  vi.stubGlobal("window", winTarget)
  return {
    setVisibility(next: "visible" | "hidden") {
      visibilityState = next
      docTarget.dispatchEvent(new Event("visibilitychange"))
    },
    blur() {
      winTarget.dispatchEvent(new Event("blur"))
    },
    focus() {
      winTarget.dispatchEvent(new Event("focus"))
    },
  }
}

function desktopWindow() {
  const focusRef: { handler: ((event: { payload: boolean }) => void) | null } = { handler: null }
  const windowMock = {
    isFocused: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    onFocusChanged: vi.fn<(cb: (event: { payload: boolean }) => void) => Promise<() => void>>().mockImplementation((cb) => {
      focusRef.handler = cb
      return Promise.resolve(() => undefined)
    }),
    show: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    unminimize: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    setFocus: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }
  mocks.getCurrentWindow.mockReturnValue(windowMock)
  return { focusRef, windowMock }
}

describe("notifications runtime", () => {
  let stop: (() => void) | null = null
  let actionCallback: ((performed: ActionPerformed) => void) | null = null
  let nativeAction: ((action: NotificationAction) => void) | null = null
  let unregisterMock: ReturnType<typeof vi.fn<() => Promise<void>>>

  beforeEach(() => {
    vi.clearAllMocks()
    stop = null
    actionCallback = null
    unregisterMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)

    mocks.isPermissionGranted.mockResolvedValue(true)
    mocks.requestPermission.mockResolvedValue("granted")
    mocks.notificationPermissionStatus.mockResolvedValue("granted")
    mocks.requestNativeNotificationPermission.mockResolvedValue("granted")
    mocks.showOsNotification.mockResolvedValue(undefined)
    nativeAction = null
    mocks.onNotificationAction.mockImplementation((handler) => {
      nativeAction = handler
      return Promise.resolve(() => undefined)
    })
    mocks.onAction.mockImplementation((cb) => {
      actionCallback = cb
      return Promise.resolve({ unregister: unregisterMock })
    })

    notificationsEnabledStore.set(true)
    notificationPermissionStore.set("unknown")
    viewStore.set("terminals")
    shownBotStore.set(null)
    clearBotToasts()
    setBot(1, "Ops")
    setSessions()
  })

  afterEach(() => {
    stop?.()
    clearBotToasts()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("normalizes notification permission states", () => {
    expect(normalizeNotificationPermission("granted")).toBe("granted")
    expect(normalizeNotificationPermission("denied")).toBe("denied")
    expect(normalizeNotificationPermission("prompt")).toBe("default")
    expect(normalizeNotificationPermission("prompt-with-rationale")).toBe("default")
    expect(normalizeNotificationPermission("default")).toBe("default")
  })

  it("requests permission on iOS when undetermined and enabled, and delivers an agent reply once granted", async () => {
    installVisibilityEnvironment("hidden")
    mocks.isPermissionGranted.mockResolvedValue(null)
    mocks.requestPermission.mockResolvedValue("granted")

    stop = await startNotifications(true)

    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(notificationPermissionStore.get()).toBe("granted")
    expect(mocks.getCurrentWindow).not.toHaveBeenCalled()

    notice(1, "review PR")
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    expect(mocks.showOsNotification).toHaveBeenCalledWith({
      id: expect.any(Number) as number,
      title: "Ops",
      body: "Finished · vps\nreview PR",
      thread: "bot:host:1",
      actionTypeId: null,
      extra: { kind: "bot", place: "host", bot: 1 },
      avatarPng: null,
    })
  })

  it("suppresses notifications when permission is denied and refreshes when returning to foreground", async () => {
    const env = installVisibilityEnvironment("visible")
    mocks.isPermissionGranted.mockResolvedValue(null)
    mocks.requestPermission.mockResolvedValueOnce("denied").mockResolvedValueOnce("granted")

    stop = await startNotifications(true)
    expect(notificationPermissionStore.get()).toBe("denied")

    env.setVisibility("hidden")
    notice(1)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    env.setVisibility("visible")
    await vi.waitFor(() => {
      expect(notificationPermissionStore.get()).toBe("granted")
    })

    env.setVisibility("hidden")
    notice(1)
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
  })

  it("does not prompt at startup when notifications are disabled, and requests when toggled on", async () => {
    installVisibilityEnvironment("visible")
    notificationsEnabledStore.set(false)
    mocks.isPermissionGranted.mockResolvedValue(null)
    mocks.requestPermission.mockResolvedValue("granted")

    stop = await startNotifications(true)

    expect(mocks.requestPermission).not.toHaveBeenCalled()
    expect(notificationPermissionStore.get()).toBe("default")

    const next = await requestNotificationPermission()
    expect(next).toBe("granted")
    expect(notificationPermissionStore.get()).toBe("granted")
  })

  it("never notifies for terminal sessions or workers changing state", async () => {
    const env = installVisibilityEnvironment("visible")
    setSessions(makeEntry(1, "working"), makeEntry(2, "working"), makeEntry(3, "working", 2))

    stop = await startNotifications(true)
    env.blur()

    setSessions(makeEntry(1, "waiting"), makeEntry(2, "done"), makeEntry(3, "waiting", 2))
    setSessions(makeEntry(1, "done"), makeEntry(2, "waiting"), makeEntry(3, "done", 2))

    expect(mocks.showOsNotification).not.toHaveBeenCalled()
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("opens the agent on iOS notification tap using the notification id and ignores dismiss", async () => {
    const env = installVisibilityEnvironment("hidden")

    stop = await startNotifications(true)

    notice(1, "ready")
    const sent = mocks.showOsNotification.mock.calls[0]?.[0]
    if (!sent || !actionCallback) throw new Error("expected a sent notification and the action listener")

    viewStore.set("settings")
    actionCallback({
      actionId: "dismiss",
      inputValue: null,
      notification: { id: sent.id } as ActionPerformed["notification"],
    })
    expect(viewStore.get()).toBe("settings")

    actionCallback({
      actionId: "tap",
      inputValue: null,
      notification: { id: sent.id } as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(shownBotStore.get()).toEqual({ place: "host", bot: 1 })
    })
    expect(viewStore.get()).toBe("bots")
    expect(mocks.getCurrentWindow).not.toHaveBeenCalled()
    env.setVisibility("visible")
  })

  it("uses desktop window focus and show APIs when not mobile", async () => {
    const { focusRef, windowMock } = desktopWindow()

    stop = await startNotifications(false, false)

    notice(1)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    focusRef.handler?.({ payload: false })
    notice(1)
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)

    actionCallback?.({
      actionId: "tap",
      inputValue: null,
      notification: { id: 999, extra: { kind: "bot", place: "host", bot: 1 } } as unknown as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(windowMock.setFocus).toHaveBeenCalledTimes(1)
    })
    expect(windowMock.show).toHaveBeenCalledTimes(1)
    expect(windowMock.unminimize).toHaveBeenCalledTimes(1)
  })

  it("reports errors when the action listener is unsupported and still delivers notifications", async () => {
    installVisibilityEnvironment("hidden")
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    mocks.onAction.mockRejectedValue(new Error("unsupported"))

    stop = await startNotifications(true)

    expect(errorSpy).toHaveBeenCalledTimes(1)
    notice(1)
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
  })

  it("uses native macOS commands at startup and re-syncs permission on window focus regain", async () => {
    const { focusRef } = desktopWindow()
    mocks.notificationPermissionStatus
      .mockResolvedValueOnce("default")
      .mockResolvedValueOnce("granted")
      .mockResolvedValueOnce("denied")
    mocks.requestNativeNotificationPermission.mockResolvedValueOnce("denied")

    stop = await startNotifications(false, true)

    expect(mocks.notificationPermissionStatus).toHaveBeenCalledTimes(1)
    expect(mocks.requestNativeNotificationPermission).toHaveBeenCalledTimes(1)
    expect(mocks.isPermissionGranted).not.toHaveBeenCalled()
    expect(mocks.requestPermission).not.toHaveBeenCalled()
    expect(notificationPermissionStore.get()).toBe("denied")

    focusRef.handler?.({ payload: false })
    notice(1)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    focusRef.handler?.({ payload: true })
    await vi.waitFor(() => {
      expect(notificationPermissionStore.get()).toBe("granted")
    })

    focusRef.handler?.({ payload: false })
    notice(1)
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)

    const sent = mocks.showOsNotification.mock.calls[0]?.[0]
    if (!sent || !nativeAction) throw new Error("expected a native notification and its action listener")
    viewStore.set("settings")
    nativeAction({ actionId: "tap", extra: sent.extra })
    await vi.waitFor(() => {
      expect(shownBotStore.get()).toEqual({ place: "host", bot: 1 })
    })
    expect(viewStore.get()).toBe("bots")

    focusRef.handler?.({ payload: true })
    await vi.waitFor(() => {
      expect(notificationPermissionStore.get()).toBe("denied")
    })
  })

  it("does not re-request macOS permission on startup when already denied and refreshes via native IPC", async () => {
    mocks.getCurrentWindow.mockReturnValue({
      isFocused: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      onFocusChanged: vi.fn<() => Promise<() => void>>().mockResolvedValue(() => undefined),
    })
    mocks.notificationPermissionStatus.mockResolvedValueOnce("denied").mockResolvedValueOnce("granted")

    stop = await startNotifications(false, true)

    expect(mocks.requestNativeNotificationPermission).not.toHaveBeenCalled()
    expect(notificationPermissionStore.get()).toBe("denied")

    const refreshed = await refreshNotificationPermission(false, true)
    expect(refreshed).toBe("granted")
    expect(notificationPermissionStore.get()).toBe("granted")
  })
})
