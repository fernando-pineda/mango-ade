import type { ActionPerformed } from "@tauri-apps/plugin-notification"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  botHistory: vi.fn(),
  deleteBot: vi.fn(),
  listBots: vi.fn(),
  onBotReport: vi.fn(),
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
  botHistory: mocks.botHistory,
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: mocks.deleteBot,
  listBots: mocks.listBots,
  onBotReport: mocks.onBotReport,
  sendToBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
  stopBot: vi.fn(),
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

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

import { resetBotPreloadQueue } from "@/bots/history-cache"
import type { Bot, StoredMessage } from "@/bots/ipc"
import {
  botsStore,
  dispatchBotReport,
  emitBotFailure,
  isBotUnseen,
  markBotSeen,
  recordBotActivity,
  resetBotActivityAndSeen,
  resetBotHistoryCache,
  showBot,
  shownBotStore,
} from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import {
  answersOwner,
  botToastsStore,
  classifyBotTurnOutcome,
  clearBotToasts,
  dismissBotToast,
  latestOwnerMessageAt,
} from "./bot-notifications"
import { BotNotificationToasts } from "./bot-toast"
import { notificationPermissionStore, notificationsEnabledStore } from "./notification-setting"
import { startNotifications } from "./notifications"

function makeBot(id: number, name: string): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: "model-a",
      effort: null,
      soul: "",
      instructions: "",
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

function reportMessage(text: string, sentAtMs = 5000): StoredMessage {
  return {
    role: "system",
    kind: "agent-report",
    agent: { session: 14, name: "worker-1", program: "shell" },
    parts: [{ type: "text", text }],
    sentAtMs,
  }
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
    resetBotPreloadQueue()
    resetBotHistoryCache()
    resetBotActivityAndSeen()
    clearBotToasts()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    notificationsEnabledStore.set(true)
    notificationPermissionStore.set("unknown")
    placesStore.set({
      places: [{ place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1.2.0", display: false }, sessions: [] }],
      sessions: new Map(),
      displays: new Set(),
    })
    mocks.isPermissionGranted.mockResolvedValue(true)
    mocks.notificationPermissionStatus.mockResolvedValue("granted")
    mocks.requestPermission.mockResolvedValue("granted")
    mocks.registerActionTypes.mockResolvedValue(undefined)
    mocks.onAction.mockImplementation((cb) => {
      actionCallback = cb
      return Promise.resolve({ unregister: () => Promise.resolve(undefined) })
    })
    mocks.getCurrentWindow.mockReturnValue(windowMock)
    mocks.botHistory.mockResolvedValue({ messages: [], replying: null })
  })

  afterEach(() => {
    stop?.()
    clearBotToasts()
    resetBotPreloadQueue()
    resetBotHistoryCache()
  })

  it("notifies with OS banner + in-app toast when an unfocused bot finishes replying and opens on click", async () => {
    const bot = makeBot(1, "Ops")
    setBots("host", [{ bot, replying: true }])
    stop = await startNotifications(false, false)

    mocks.botHistory.mockResolvedValueOnce({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Status?" }], sentAtMs: 7000 },
        { role: "assistant", parts: [{ type: "text", text: "Deploy checks are green." }], sentAtMs: 9000 },
      ],
      replying: null,
    })

    setBots("host", [{ bot, replying: false }])
    recordBotActivity("host", 1, 9000)
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({
      place: "host",
      placeLabel: "vps",
      bot: 1,
      botName: "Ops",
      kind: "finished",
      headline: "Finished replying",
      detail: "Deploy checks are green.",
    })

    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)
    const osCall = mocks.sendNotification.mock.calls[0]?.[0] as {
      id: number
      title: string
      body: string
      extra: { kind: string; place: string; bot: number }
    }
    expect(osCall.title).toBe("Mango needs you")
    expect(osCall.body).toBe("Ops finished · vps\nDeploy checks are green.")
    expect(osCall.extra).toEqual({ kind: "bot", place: "host", bot: 1 })
    expect(isBotUnseen("host", 1, false)).toBe(true)

    const html = renderToStaticMarkup(createElement(BotNotificationToasts))
    expect(html).toContain('data-bot-toast="host:1"')
    expect(html).toContain("Ops")
    expect(html).toContain("Finished")
    expect(html).toContain("Deploy checks are green.")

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
    expect(isBotUnseen("host", 1, false)).toBe(false)
  })

  it("suppresses notifications when the user is actively viewing that bot, and notifies when unfocused", async () => {
    const bot = makeBot(2, "Reviewer")
    setBots("host", [{ bot, replying: true }])
    showBot("host", 2)
    stop = await startNotifications(false, false)

    setBots("host", [{ bot, replying: false }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()

    focusHandler?.({ payload: false })
    setBots("host", [{ bot, replying: true }])
    mocks.botHistory.mockResolvedValueOnce({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Status?" }], sentAtMs: 7000 },
        { role: "assistant", parts: [{ type: "text", text: "Ready while window blurred." }], sentAtMs: 9100 },
      ],
      replying: null,
    })
    setBots("host", [{ bot, replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)

    focusHandler?.({ payload: true })
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("does not notify for worker reports or the bot turns they trigger", async () => {
    const bot = makeBot(3, "Coordinator")
    setBots("host", [{ bot, replying: false }])
    stop = await startNotifications(false, false)

    dispatchBotReport({ place: "host", bot: 3, message: reportMessage("Opened PR #105", 5000) })
    setBots("host", [{ bot, replying: true }])
    mocks.botHistory.mockResolvedValueOnce({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Open the PR" }], sentAtMs: 4000 },
        { role: "assistant", parts: [{ type: "text", text: "On it." }], sentAtMs: 4100 },
        reportMessage("Opened PR #105", 5000),
        { role: "assistant", parts: [{ type: "text", text: "Noted, reviewing it." }], sentAtMs: 5100 },
      ],
      replying: null,
    })
    setBots("host", [{ bot, replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()
  })

  it("treats only a turn that follows an owner message as a reply to the owner", () => {
    const text = (value: string) => [{ type: "text" as const, text: value }]
    const user = { id: "u", role: "user" as const, metadata: { sentAtMs: 100 }, parts: text("Status?") }
    const reply = { id: "a", role: "assistant" as const, metadata: { sentAtMs: 300 }, parts: text("All green.") }
    const report = { id: "r", role: "system" as const, metadata: { sentAtMs: 200 }, parts: text("Done") }
    expect(answersOwner({ messages: [user, reply], replying: null })).toBe(true)
    expect(answersOwner({ messages: [user], replying: null })).toBe(true)
    expect(answersOwner({ messages: [user, reply, report, reply], replying: null })).toBe(false)
    expect(answersOwner({ messages: [report, reply], replying: null })).toBe(false)
    expect(answersOwner({ messages: [reply], replying: null })).toBe(false)
    expect(answersOwner(null)).toBe(false)

    expect(answersOwner({ messages: [user, report, reply, reply], replying: null }, 50)).toBe(true)
    expect(answersOwner({ messages: [user, reply, report, reply], replying: null }, 100)).toBe(false)
    expect(latestOwnerMessageAt({ messages: [user, reply, report], replying: null })).toBe(100)
    expect(latestOwnerMessageAt({ messages: [report, reply], replying: null })).toBeUndefined()
  })

  it("notifies an owner reply once and stays silent for a later worker-driven turn", async () => {
    const bot = makeBot(6, "Lead")
    setBots("host", [{ bot, replying: true }])
    stop = await startNotifications(false, false)

    const owner = { role: "user" as const, parts: [{ type: "text" as const, text: "Ship it" }], sentAtMs: 1000 }
    const shipped = { role: "assistant" as const, parts: [{ type: "text" as const, text: "Shipping." }], sentAtMs: 1100 }
    mocks.botHistory.mockResolvedValueOnce({ messages: [owner, shipped], replying: null })
    setBots("host", [{ bot, replying: false }])
    await flush()
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)

    setBots("host", [{ bot, replying: true }])
    mocks.botHistory.mockResolvedValueOnce({
      messages: [
        owner,
        shipped,
        reportMessage("Deployed", 2000),
        { role: "assistant", parts: [{ type: "text", text: "Noted." }], sentAtMs: 2100 },
      ],
      replying: null,
    })
    setBots("host", [{ bot, replying: false }])
    await flush()
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)
  })

  it("notifies on turn failures from history bracket errors and direct failure events without duplicating", async () => {
    const bot = makeBot(4, "Builder")
    setBots("host", [{ bot, replying: true }])
    stop = await startNotifications(false, false)

    mocks.botHistory.mockResolvedValueOnce({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Status?" }], sentAtMs: 7000 },
        { role: "assistant", parts: [{ type: "text", text: "Running deploy...\n\n[Missing vault key]" }], sentAtMs: 8000 },
      ],
      replying: null,
    })

    setBots("host", [{ bot, replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({
      kind: "failed",
      headline: "Turn failed",
      detail: "Missing vault key",
    })
    const html = renderToStaticMarkup(createElement(BotNotificationToasts))
    expect(html).toContain('role="alert"')
    expect(html).toContain("Failed")

    const firstToast = botToastsStore.get()[0]
    if (!firstToast) throw new Error("expected failure toast")
    dismissBotToast(firstToast.id)
    expect(botToastsStore.get()).toHaveLength(0)

    setBots("host", [{ bot, replying: true }])
    emitBotFailure("host", 4, "Connection reset by peer")
    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]?.detail).toBe("Connection reset by peer")

    setBots("host", [{ bot, replying: false }])
    await flush()
    expect(botToastsStore.get()).toHaveLength(1)
  })

  it("classifies assistant outcome cleanly for normal replies, errors, and owner stops", () => {
    expect(
      classifyBotTurnOutcome({
        messages: [{ id: "1", role: "assistant", parts: [{ type: "text", text: "All good [1](https://example.com)" }] }],
        replying: null,
      }),
    ).toEqual({ kind: "finished", detail: "All good [1](https://example.com)" })

    expect(
      classifyBotTurnOutcome({
        messages: [{ id: "1", role: "assistant", parts: [{ type: "text", text: "Partial\n\n[Provider timeout]" }] }],
        replying: null,
      }),
    ).toEqual({ kind: "failed", detail: "Provider timeout" })

    expect(
      classifyBotTurnOutcome({
        messages: [
          {
            id: "1",
            role: "assistant",
            parts: [{ type: "dynamic-tool", toolCallId: "1", toolName: "prompt_agent", input: {}, state: "output-error", errorText: "stopped by the owner" }],
          },
        ],
        replying: null,
      }),
    ).toEqual({ kind: "finished", detail: null })
  })

  it("respects notificationsEnabledStore when disabled and marks unseen cleanly", async () => {
    const bot = makeBot(5, "Muted")
    notificationsEnabledStore.set(false)
    setBots("host", [{ bot, replying: true }])
    stop = await startNotifications(false, false)

    setBots("host", [{ bot, replying: false }])
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()
    markBotSeen("host", 5, 100)
    expect(isBotUnseen("host", 5, false)).toBe(false)
  })
})