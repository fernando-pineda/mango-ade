import type { ActionPerformed } from "@tauri-apps/plugin-notification"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteBot: vi.fn(),
  listBots: vi.fn(),
  isPermissionGranted: vi.fn<() => Promise<boolean | null>>(),
  requestPermission: vi.fn<() => Promise<string>>(),
  sendNotification: vi.fn<(options: unknown) => void>(),
  registerActionTypes: vi.fn<(types: unknown) => Promise<void>>(),
  onAction: vi.fn<(cb: (performed: ActionPerformed) => void) => Promise<{ unregister: () => Promise<void> }>>(),
  getCurrentWindow: vi.fn(),
  notificationPermissionStatus: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
  requestNativeNotificationPermission: vi.fn<() => Promise<"granted" | "denied" | "default">>(),
}))

vi.mock("@/bots/ipc", () => ({
  botHistory: vi.fn(),
  refreshBot: vi.fn(),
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
  sendNotification: mocks.sendNotification,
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

  it("notifies with OS banner + in-app toast when an unfocused agent finishes a reply and opens on click", async () => {
    setBots("host", [{ bot: makeBot(1, "Ops"), replying: true }])
    stop = await startNotifications(false, false)

    setBots("host", [{ bot: makeBot(1, "Ops"), replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({
      place: "host",
      placeLabel: "vps",
      bot: 1,
      botName: "Ops",
      kind: "done",
      headline: "Finished",
      detail: null,
    })

    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)
    const osCall = mocks.sendNotification.mock.calls[0]?.[0] as {
      id: number
      title: string
      body: string
      extra: { kind: string; place: string; bot: number }
    }
    expect(osCall.title).toBe("Mango needs you")
    expect(osCall.body).toBe("Ops is done · vps")
    expect(osCall.extra).toEqual({ kind: "bot", place: "host", bot: 1 })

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

  it("suppresses notifications when the user is actively viewing that agent, and notifies when unfocused", async () => {
    setBots("host", [{ bot: makeBot(2, "Reviewer"), replying: true }])
    showBot("host", 2)
    stop = await startNotifications(false, false)

    setBots("host", [{ bot: makeBot(2, "Reviewer"), replying: false }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()

    focusHandler?.({ payload: false })
    setBots("host", [{ bot: makeBot(2, "Reviewer"), replying: true }])
    setBots("host", [{ bot: makeBot(2, "Reviewer"), replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)

    focusHandler?.({ payload: true })
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("stays quiet for replies to worker reports, peer agent messages and scheduled tasks", async () => {
    stop = await startNotifications(false, false)
    for (const kind of ["agent-report", "bot-message", "scheduled-task"] as const) {
      setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: false }])
      receiveReport({ place: "host", bot: 3, message: { role: "system", parts: [{ type: "text", text: "done" }], sentAtMs: 5, kind } })
      setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: true }])
      setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: false }])
      await flush()
    }
    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()

    setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: true }])
    setBots("host", [{ bot: makeBot(3, "Coordinator"), replying: false }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(1)
  })

  it("still notifies the owner's reply when a worker report lands during that turn", async () => {
    setBots("host", [{ bot: makeBot(7, "Lead"), replying: true }])
    stop = await startNotifications(false, false)
    receiveReport({ place: "host", bot: 7, message: { role: "system", parts: [{ type: "text", text: "done" }], sentAtMs: 5, kind: "agent-report" } })
    setBots("host", [{ bot: makeBot(7, "Lead"), replying: false }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(1)
  })

  it("only notifies when a reply ends, not while an agent stays idle or keeps replying", async () => {
    setBots("host", [{ bot: makeBot(4, "Idle"), replying: false }])
    stop = await startNotifications(false, false)
    setBots("host", [{ bot: makeBot(4, "Idle"), replying: false }, { bot: makeBot(6, "Busy"), replying: true }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("respects notificationsEnabledStore when disabled and marks unseen cleanly", async () => {
    notificationsEnabledStore.set(false)
    setBots("host", [{ bot: makeBot(5, "Muted"), replying: true }])
    stop = await startNotifications(false, false)

    setBots("host", [{ bot: makeBot(5, "Muted"), replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()
    markBotSeen("host", 5, Date.now())
    expect(isBotUnseen("host", 5, false)).toBe(false)
  })
})
