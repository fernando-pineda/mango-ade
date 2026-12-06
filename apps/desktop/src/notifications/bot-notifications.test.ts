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

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

import type { Bot } from "@/bots/ipc"
import { botsStore, isBotUnseen, markBotSeen, resetBotActivityAndSeen, showBot, shownBotStore } from "@/bots/store"
import type { PlaceId, Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"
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
      effort: null,
      soul: "",
      instructions: "",
      extra_args: "",
    },
  }
}

function setBots(place: PlaceId, entries: Array<{ bot: Bot; terminal: number | null }>) {
  const next = new Map(botsStore.get())
  next.set(place, {
    bots: entries,
    providers: null,
    error: null,
    providersError: null,
  })
  botsStore.set(next)
}

function sessionEntry(id: number, ownerBot: number, state: Session["state"], statusText: string | null = null): SessionEntry {
  const key = `host:${String(id)}`
  return {
    key,
    place: "host",
    placeLabel: "vps",
    parentKey: null,
    agentKey: key,
    session: {
      id,
      parent: null,
      name: "bot",
      cwd: "/",
      state,
      statusText,
      lastActivityMs: 1,
      program: "claude",
      running: true,
      mobileViewing: false,
      ownerBot,
    },
  }
}

function setSessions(...entries: SessionEntry[]) {
  placesStore.set({ places: [HOST], sessions: new Map(entries.map((entry) => [entry.key, entry])), displays: new Set() })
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

  it("notifies with OS banner + in-app toast when an unfocused bot terminal finishes and opens on click", async () => {
    setBots("host", [{ bot: makeBot(1, "Ops"), terminal: 20 }])
    setSessions(sessionEntry(20, 1, "working"))
    stop = await startNotifications(false, false)

    setSessions(sessionEntry(20, 1, "done", "Deploy checks are green."))
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({
      place: "host",
      placeLabel: "vps",
      bot: 1,
      botName: "Ops",
      kind: "done",
      headline: "Finished",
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
    expect(osCall.body).toBe("Ops is done · vps\nDeploy checks are green.")
    expect(osCall.extra).toEqual({ kind: "bot", place: "host", bot: 1 })

    const html = renderToStaticMarkup(createElement(BotNotificationToasts))
    expect(html).toContain('data-bot-toast="host:1"')
    expect(html).toContain("Ops")
    expect(html).toContain("Done")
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
  })

  it("suppresses notifications when the user is actively viewing that bot, and notifies when unfocused", async () => {
    setBots("host", [{ bot: makeBot(2, "Reviewer"), terminal: 21 }])
    setSessions(sessionEntry(21, 2, "working"))
    showBot("host", 2)
    stop = await startNotifications(false, false)

    setSessions(sessionEntry(21, 2, "done"))
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()

    focusHandler?.({ payload: false })
    setSessions(sessionEntry(21, 2, "waiting", "Allow edits?"))
    await flush()

    expect(botToastsStore.get()).toHaveLength(1)
    expect(botToastsStore.get()[0]).toMatchObject({ kind: "waiting", headline: "Waiting for you", detail: "Allow edits?" })
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1)

    focusHandler?.({ payload: true })
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("only notifies on a change of the bot's own terminal state", async () => {
    setBots("host", [{ bot: makeBot(3, "Coordinator"), terminal: 22 }])
    setSessions(sessionEntry(22, 3, "done"), sessionEntry(30, 3, "working"))
    stop = await startNotifications(false, false)

    setSessions(sessionEntry(22, 3, "done"), sessionEntry(30, 3, "done"))
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)

    setSessions(sessionEntry(22, 3, "working"), sessionEntry(30, 3, "done"))
    await flush()
    expect(botToastsStore.get()).toHaveLength(0)
  })

  it("respects notificationsEnabledStore when disabled and marks unseen cleanly", async () => {
    notificationsEnabledStore.set(false)
    setBots("host", [{ bot: makeBot(5, "Muted"), terminal: 23 }])
    setSessions(sessionEntry(23, 5, "working"))
    stop = await startNotifications(false, false)

    setSessions(sessionEntry(23, 5, "done"))
    await flush()

    expect(botToastsStore.get()).toHaveLength(0)
    expect(mocks.sendNotification).not.toHaveBeenCalled()
    markBotSeen("host", 5, 100)
    expect(isBotUnseen("host", 5, false)).toBe(false)
  })
})
