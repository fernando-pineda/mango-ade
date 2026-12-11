import type { ActionPerformed } from "@tauri-apps/plugin-notification"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { NotificationAction, OsNotification } from "@/lib/ipc"

import type { Session } from "@/lib/ipc"
import { placesStore, type SessionEntry, type SessionKey } from "@/state/places"
import { viewStore } from "@/state/view"
import { openSession, workspaceStore } from "@/state/workspace"

const mocks = vi.hoisted(() => ({
  isPermissionGranted: vi.fn<() => Promise<boolean | null>>(),
  requestPermission: vi.fn<() => Promise<string>>(),
  showOsNotification: vi.fn<(notification: OsNotification) => Promise<void>>(),
  onNotificationAction: vi.fn<(handler: (action: NotificationAction) => void) => Promise<() => void>>(),
  registerActionTypes: vi.fn<(types: unknown) => Promise<void>>(),
  onAction: vi.fn<(cb: (performed: ActionPerformed) => void) => Promise<{ unregister: () => Promise<void> }>>(),
  getCurrentWindow: vi.fn(),
  notificationPermissionStatus: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
  requestNativeNotificationPermission: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
}))

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: mocks.isPermissionGranted,
  requestPermission: mocks.requestPermission,
  registerActionTypes: mocks.registerActionTypes,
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

import { AGENT_ACTIONS } from "./agent-changes"
import {
  normalizeNotificationPermission,
  notificationPermissionStore,
  notificationsEnabledStore,
} from "./notification-setting"
import { refreshNotificationPermission, requestNotificationPermission, startNotifications } from "./notifications"
import { quickReplyStore } from "./targets"

function makeEntry(
  id: number,
  state: Session["state"],
  parent: number | null = null,
  statusText: string | null = null,
  running = true,
): SessionEntry {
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
      statusText,
      lastActivityMs: 0,
      program: null,
      running,
      mobileViewing: false,
      ownerBot: null,
    },
  }
}

function setSessions(...entries: SessionEntry[]) {
  placesStore.set({
    places: [],
    sessions: new Map(entries.map((entry) => [entry.key, entry])),
    displays: new Set(),
  })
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
    mocks.registerActionTypes.mockResolvedValue(undefined)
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
    quickReplyStore.set(null)
    viewStore.set("terminals")
    workspaceStore.set({ pinned: [], pinnedBots: [], collapsed: [], seen: {}, layouts: {}, tabs: {}, active: null })
    setSessions()
  })

  afterEach(() => {
    stop?.()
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

  it("requests permission on iOS when undetermined and enabled, and delivers notifications once granted", async () => {
    installVisibilityEnvironment("hidden")
    mocks.isPermissionGranted.mockResolvedValue(null)
    mocks.requestPermission.mockResolvedValue("granted")
    setSessions(makeEntry(1, "working"))

    stop = await startNotifications(true)

    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(notificationPermissionStore.get()).toBe("granted")
    expect(mocks.getCurrentWindow).not.toHaveBeenCalled()

    setSessions(makeEntry(1, "waiting", null, "review PR"))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    expect(mocks.showOsNotification).toHaveBeenCalledWith(
      {
        id: expect.any(Number) as number,
        title: "agent-1",
        body: "Waiting for you · vps\nreview PR",
        thread: "session:host:1",
        actionTypeId: AGENT_ACTIONS,
        extra: { key: "host:1" },
        avatarPng: null,
      },
    )
  })

  it("suppresses notifications when permission is denied and refreshes when returning to foreground", async () => {
    const env = installVisibilityEnvironment("visible")
    mocks.isPermissionGranted.mockResolvedValue(null)
    mocks.requestPermission.mockResolvedValueOnce("denied").mockResolvedValueOnce("granted")
    setSessions(makeEntry(1, "working"))

    stop = await startNotifications(true)
    expect(notificationPermissionStore.get()).toBe("denied")

    env.setVisibility("hidden")
    setSessions(makeEntry(1, "waiting"))
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    env.setVisibility("visible")
    await vi.waitFor(() => {
      expect(notificationPermissionStore.get()).toBe("granted")
    })

    env.setVisibility("hidden")
    setSessions(makeEntry(1, "done"))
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

  it("tracks mobile visibility and suppresses active session while notifying other main sessions and never workers", async () => {
    const env = installVisibilityEnvironment("visible")
    openSession("host:1", "host:1")
    setSessions(makeEntry(1, "working"), makeEntry(2, "working"), makeEntry(3, "working", 2))

    stop = await startNotifications(true)

    setSessions(makeEntry(1, "waiting"), makeEntry(2, "waiting"), makeEntry(3, "waiting", 2))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    expect(mocks.showOsNotification).toHaveBeenCalledWith(
      expect.objectContaining({ extra: { key: "host:2" } }),
    )

    mocks.showOsNotification.mockClear()
    env.blur()
    setSessions(makeEntry(1, "done"), makeEntry(2, "waiting"), makeEntry(3, "done", 2))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    expect(mocks.showOsNotification).toHaveBeenCalledWith(
      expect.objectContaining({ extra: { key: "host:1" } }),
    )

    mocks.showOsNotification.mockClear()
    env.focus()
    viewStore.set("bots")
    setSessions(makeEntry(1, "working"), makeEntry(2, "done"), makeEntry(3, "done", 2))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    expect(mocks.showOsNotification).toHaveBeenCalledWith(
      expect.objectContaining({ extra: { key: "host:2" } }),
    )
  })

  it("opens session and quick reply on iOS notification tap and Reply action using notification id", async () => {
    const env = installVisibilityEnvironment("hidden")
    setSessions(makeEntry(1, "working"), makeEntry(2, "working"))

    stop = await startNotifications(true)

    expect(mocks.registerActionTypes).toHaveBeenCalledWith([
      { id: AGENT_ACTIONS, actions: [{ id: "reply", title: "Reply", foreground: true }] },
    ])

    setSessions(makeEntry(1, "waiting"), makeEntry(2, "done", null, null, false))
    const sent = mocks.showOsNotification.mock.calls.map(([arg]) => ({ ...arg, extra: arg.extra as { key: SessionKey } }))
    const sentOne = sent.find((item) => item.extra.key === "host:1")
    const sentTwo = sent.find((item) => item.extra.key === "host:2")
    if (!sentOne || !sentTwo || !actionCallback) throw new Error("expected sent notifications and action listener")
    expect(sentTwo).toMatchObject({ title: "agent-2", body: "Done · vps", actionTypeId: null })

    viewStore.set("settings")
    actionCallback({
      actionId: "dismiss",
      inputValue: null,
      notification: { id: sentOne.id } as ActionPerformed["notification"],
    })
    expect(viewStore.get()).toBe("settings")
    expect(quickReplyStore.get()).toBeNull()

    actionCallback({
      actionId: "tap",
      inputValue: null,
      notification: { id: sentOne.id } as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(workspaceStore.get().active).toBe("host:1")
    })
    expect(viewStore.get()).toBe("terminals")
    expect(quickReplyStore.get()).toBeNull()
    expect(mocks.getCurrentWindow).not.toHaveBeenCalled()

    viewStore.set("bots")
    actionCallback({
      actionId: "reply",
      inputValue: null,
      notification: { id: sentOne.id } as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(quickReplyStore.get()).toBe("host:1")
    })
    expect(viewStore.get()).toBe("terminals")

    quickReplyStore.set(null)
    actionCallback({
      actionId: "reply",
      inputValue: null,
      notification: { id: sentTwo.id } as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(workspaceStore.get().active).toBe("host:2")
    })
    expect(quickReplyStore.get()).toBeNull()
    env.setVisibility("visible")
  })

  it("uses desktop window focus and show APIs when not mobile", async () => {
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
    openSession("host:1", "host:1")
    setSessions(makeEntry(1, "working"))

    stop = await startNotifications(false, false)

    setSessions(makeEntry(1, "waiting"))
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    focusRef.handler?.({ payload: false })
    setSessions(makeEntry(1, "done"))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)

    actionCallback?.({
      actionId: "tap",
      inputValue: null,
      notification: { id: 999, extra: { key: "host:1" } } as unknown as ActionPerformed["notification"],
    })
    await vi.waitFor(() => {
      expect(windowMock.setFocus).toHaveBeenCalledTimes(1)
    })
    expect(windowMock.show).toHaveBeenCalledTimes(1)
    expect(windowMock.unminimize).toHaveBeenCalledTimes(1)
  })

  it("reports errors when action registration is unsupported and still delivers notifications", async () => {
    installVisibilityEnvironment("hidden")
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    mocks.registerActionTypes.mockRejectedValue(new Error("unsupported"))
    mocks.onAction.mockRejectedValue(new Error("unsupported"))
    setSessions(makeEntry(1, "working"))

    stop = await startNotifications(true)

    expect(errorSpy).toHaveBeenCalledTimes(2)
    setSessions(makeEntry(1, "waiting"))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
  })

  it("uses native macOS commands at startup and re-syncs permission on window focus regain", async () => {
    const focusRef: { handler: ((event: { payload: boolean }) => void) | null } = { handler: null }
    mocks.getCurrentWindow.mockReturnValue({
      isFocused: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      onFocusChanged: vi.fn<(cb: (event: { payload: boolean }) => void) => Promise<() => void>>().mockImplementation((cb) => {
        focusRef.handler = cb
        return Promise.resolve(() => undefined)
      }),
      show: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      unminimize: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      setFocus: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    })
    mocks.notificationPermissionStatus
      .mockResolvedValueOnce("default")
      .mockResolvedValueOnce("granted")
      .mockResolvedValueOnce("denied")
    mocks.requestNativeNotificationPermission.mockResolvedValueOnce("denied")
    setSessions(makeEntry(1, "working"))

    stop = await startNotifications(false, true)

    expect(mocks.notificationPermissionStatus).toHaveBeenCalledTimes(1)
    expect(mocks.requestNativeNotificationPermission).toHaveBeenCalledTimes(1)
    expect(mocks.isPermissionGranted).not.toHaveBeenCalled()
    expect(mocks.requestPermission).not.toHaveBeenCalled()
    expect(notificationPermissionStore.get()).toBe("denied")

    focusRef.handler?.({ payload: false })
    setSessions(makeEntry(1, "waiting"))
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    focusRef.handler?.({ payload: true })
    await vi.waitFor(() => {
      expect(notificationPermissionStore.get()).toBe("granted")
    })

    focusRef.handler?.({ payload: false })
    setSessions(makeEntry(1, "done"))
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)

    const sent = mocks.showOsNotification.mock.calls[0]?.[0]
    if (!sent || !nativeAction) throw new Error("expected a native notification and its action listener")
    viewStore.set("settings")
    nativeAction({ actionId: "reply", extra: sent.extra })
    await vi.waitFor(() => {
      expect(quickReplyStore.get()).toBe("host:1")
    })
    expect(viewStore.get()).toBe("terminals")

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
