import type { ActionPerformed } from "@tauri-apps/plugin-notification"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { NotificationAction, OsNotification } from "@/lib/ipc"

const mocks = vi.hoisted(() => ({
  deleteBot: vi.fn(),
  listBots: vi.fn(),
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

vi.mock("@/bots/ipc", () => ({
  botHistory: vi.fn(),
  clearBot: vi.fn(),
  sendToBot: vi.fn(),
  stopBot: vi.fn(),
  subscribeBot: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: mocks.deleteBot,
  listBots: mocks.listBots,
  setBotProviderEnabled: vi.fn(),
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

vi.mock("@/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ipc")>("@/lib/ipc")
  return {
    ...actual,
    notificationPermissionStatus: mocks.notificationPermissionStatus,
    requestNativeNotificationPermission: mocks.requestNativeNotificationPermission,
    showOsNotification: mocks.showOsNotification,
    onNotificationAction: mocks.onNotificationAction,
  }
})

import type { Bot } from "@/bots/ipc"
import { botsStore, isBotUnseen, markBotSeen, resetBotActivityAndSeen, showBot, shownBotStore } from "@/bots/store"
import { receiveReport } from "@/bots/chat-store"
import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { botToastsStore, clearBotToasts } from "./bot-notifications"
import { BotNotificationToasts } from "./bot-toast"
import { notificationPermissionStore, notificationsEnabledStore } from "./notification-setting"
import { startNotifications } from "./notifications"

const HOST = { place: "host", label: "vps", status: { kind: "connected" as const, daemonVersion: "1.2.0", display: false }, sessions: [] }

function makeBot(id: number, name: string): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: null,
      effort: null,
      soul: "",
      instructions: "",
      extra_args: "",
    },
  }
}

function setBots(place: PlaceId, entries: Array<{ bot: Bot; replying: boolean }>) {
  const next = new Map(botsStore.get())
  next.set(place, {
    bots: entries,
    providers: null,
    error: null,
    providersError: null,
  })
  botsStore.set(next)
}

function setSessions() {
  placesStore.set({ places: [HOST], sessions: new Map(), displays: new Set() })
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe("bot notifications", () => {
  let stop: (() => void) | null = null
  let actionCallback: ((performed: ActionPerformed) => void) | null = null
  let nativeAction: ((action: NotificationAction) => void) | null = null
  let focusHandler: ((event: { payload: boolean }) => void) | null = null
  const windowMock = {
    isFocused: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    onFocusChanged: vi.fn<(cb: (event: { payload: boolean }) => void) => Promise<() => void>>().mockImplementation((cb) => {
      focusHandler = cb
      return Promise.resolve(() => undefined)
    }),
    show: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    unminimize: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    setFocus: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    stop = null
    actionCallback = null
    focusHandler = null
    resetBotActivityAndSeen()
    clearBotToasts()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    notificationsEnabledStore.set(true)
    notificationPermissionStore.set("unknown")
    setSessions()
    mocks.isPermissionGranted.mockResolvedValue(true)
    mocks.notificationPermissionStatus.mockResolvedValue("granted")
    mocks.requestPermission.mockResolvedValue("granted")
    mocks.registerActionTypes.mockResolvedValue(undefined)
    mocks.showOsNotification.mockResolvedValue(undefined)
    nativeAction = null
    mocks.onNotificationAction.mockImplementation((handler) => {
      nativeAction = handler
      return Promise.resolve(() => undefined)
    })
    mocks.onAction.mockImplementation((cb) => {
      actionCallback = cb
      return Promise.resolve({ unregister: () => Promise.resolve(undefined) })
    })
    mocks.getCurrentWindow.mockReturnValue(windowMock)
  })

  afterEach(() => {
    stop?.()
    clearBotToasts()
  })

  function notice(bot: number, outcome: "finished" | "failed", detail: string | null) {
    receiveReport({ type: "notified", place: "host", bot, outcome, detail })
  }

  it("notifies with OS banner + in-app toast when an unfocused agent replies to the owner and opens on click", async () => {
    setBots("host", [{ bot: makeBot(1, "Ops"), replying: true }])
    stop = await startNotifications(false, false)
    focusHandler?.({ payload: false })

    notice(1, "finished", "PR #120 opened")
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({
      place: "host",
      placeLabel: "vps",
      bot: 1,
      botName: "Ops",
      kind: "done",
      headline: "Finished",
      detail: "PR #120 opened",
    })

    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)
    const osCall = mocks.showOsNotification.mock.calls[0]?.[0]
    if (!osCall) throw new Error("expected an OS notification")
    expect(osCall).toEqual({
      id: expect.any(Number) as number,
      title: "Ops",
      body: "Finished · vps\nPR #120 opened",
      thread: "bot:host:1",
      actionTypeId: null,
      extra: { kind: "bot", place: "host", bot: 1 },
      avatarPng: null,
    })

    const html = renderToStaticMarkup(createElement(BotNotificationToasts))
    expect(html).toContain('data-bot-toast="host:1"')
    expect(html).toContain("Ops")

    actionCallback?.({
      actionId: "tap",
      inputValue: null,
      notification: { id: osCall.id } as ActionPerformed["notification"],
    })

    await vi.waitFor(() => {
      expect(windowMock.setFocus).toHaveBeenCalledTimes(1)
    })
    expect(viewStore.get()).toBe("bots")
    expect(shownBotStore.get()).toEqual({ place: "host", bot: 1 })
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("shows only the in-app toast while the window is focused on another view", async () => {
    setBots("host", [{ bot: makeBot(8, "Writer"), replying: true }])
    stop = await startNotifications(false, false)

    notice(8, "finished", null)
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()
  })

  it("opens the agent from a native macOS notification action", async () => {
    setBots("host", [{ bot: makeBot(9, "Mac"), replying: true }])
    stop = await startNotifications(false, true)
    focusHandler?.({ payload: false })

    notice(9, "finished", null)
    await flush()

    const sent = mocks.showOsNotification.mock.calls[0]?.[0]
    if (!sent || !nativeAction) throw new Error("expected a native notification and its action listener")
    nativeAction({ actionId: "tap", extra: sent.extra })

    await vi.waitFor(() => {
      expect(shownBotStore.get()).toEqual({ place: "host", bot: 9 })
    })
    expect(viewStore.get()).toBe("bots")
  })

  it("suppresses notifications when the user is actively viewing that agent, and notifies when unfocused", async () => {
    setBots("host", [{ bot: makeBot(2, "Reviewer"), replying: true }])
    showBot("host", 2)
    stop = await startNotifications(false, false)

    notice(2, "finished", "done")
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()

    focusHandler?.({ payload: false })
    notice(2, "finished", "done")
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(mocks.showOsNotification).toHaveBeenCalledTimes(1)

    focusHandler?.({ payload: true })
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("stays quiet when a reply ends without a daemon notification", async () => {
    setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: false }])
    stop = await startNotifications(false, false)
    focusHandler?.({ payload: false })

    setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: true }])
    receiveReport({ type: "turn", place: "host", bot: 3, replying: true })
    setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: false }])
    receiveReport({ type: "turn", place: "host", bot: 3, replying: false })
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()
  })

  it("shows the failure reason when the daemon reports a failed reply", async () => {
    setBots("host", [{ bot: makeBot(6, "Builder"), replying: true }])
    stop = await startNotifications(false, false)
    focusHandler?.({ payload: false })

    notice(6, "failed", "provider timeout")
    await flush()

    expect(botToastsStore.get()[0]).toMatchObject({ kind: "failed", headline: "Failed", detail: "provider timeout" })
    expect(mocks.showOsNotification.mock.calls[0]?.[0]).toMatchObject({ body: "Failed · vps\nprovider timeout" })
  })

  it("collapses whitespace and shortens a long reply in the notification", async () => {
    setBots("host", [{ bot: makeBot(4, "Writer"), replying: true }])
    stop = await startNotifications(false, false)

    notice(4, "finished", `first line\n\n${"x".repeat(400)}`)
    await flush()

    const detail = botToastsStore.get()[0]?.detail ?? ""
    expect(detail.startsWith("first line xxx")).toBe(true)
    expect(detail.endsWith("...")).toBe(true)
    expect(Array.from(detail)).toHaveLength(163)
  })

  it("respects notificationsEnabledStore when disabled and marks unseen cleanly", async () => {
    notificationsEnabledStore.set(false)
    setBots("host", [{ bot: makeBot(5, "Muted"), replying: true }])
    stop = await startNotifications(false, false)

    notice(5, "finished", "hello")
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.showOsNotification).not.toHaveBeenCalled()
    markBotSeen("host", 5, Date.now())
    expect(isBotUnseen("host", 5, false)).toBe(false)
  })
})
