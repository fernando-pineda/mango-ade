import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  pendingActions: vi.fn(),
  ackPendingActions: vi.fn(),
  applyWidgetAction: vi.fn(),
  syncHomeScreen: vi.fn(),
  takeLink: vi.fn(),
  onHomeScreenReload: vi.fn(),
  listWidgets: vi.fn(),
  watchWidgets: vi.fn(),
  unwatchWidgets: vi.fn(),
  followLink: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn(), Channel: vi.fn(), addPluginListener: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined) }))
vi.mock("@/mobile/mobile-lifecycle", () => ({ subscribeMobileForeground: () => () => undefined }))
vi.mock("./ipc", () => mocks)
vi.mock("./link", () => ({ followLink: mocks.followLink, linkToken: () => "token" }))

import { placesStore } from "@/state/places"

import { startHomeScreenWidgets } from "./home-screen"
import type { PendingAction, Widget } from "./ipc"
import { widgetsStore } from "./store"

const STUDIO = { place: "studio", label: "Studio", status: { kind: "connected", daemonVersion: "2.6.1", display: false }, sessions: [] }

function widget(revision: number, home: number): Widget {
  return { slug: "score", spec: { title: "Score", state: { home }, layout: { type: "text", content: "x" } }, createdByBot: 7, createdAtMs: 1, updatedAtMs: 2, revision, lastRefreshMs: null, lastError: null }
}

describe("startHomeScreenWidgets", () => {
  let file: PendingAction[] = []
  let stop: () => void = () => undefined

  beforeEach(() => {
    vi.useFakeTimers()
    for (const mock of Object.values(mocks)) mock.mockReset()
    widgetsStore.set(new Map())
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    file = [{ id: "a", place: "studio", slug: "score", action: { type: "increment", path: "home" }, atMs: Date.now() }]
    mocks.pendingActions.mockImplementation(() => Promise.resolve([...file]))
    mocks.ackPendingActions.mockImplementation((ids: string[]) => {
      file = file.filter((entry) => !ids.includes(entry.id))
      return Promise.resolve()
    })
    mocks.applyWidgetAction.mockResolvedValue(widget(2, 5))
    mocks.syncHomeScreen.mockResolvedValue("written")
    mocks.takeLink.mockResolvedValue(null)
    mocks.onHomeScreenReload.mockResolvedValue({ unregister: () => Promise.resolve() })
    mocks.listWidgets.mockResolvedValue({ widgets: [widget(1, 4)], unsupported: false })
    mocks.watchWidgets.mockResolvedValue(3)
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it("never touches the iOS Home Screen bridge on Android", async () => {
    stop = startHomeScreenWidgets(true)
    placesStore.set({ places: [STUDIO] as never, sessions: new Map(), displays: new Set() })
    await vi.runAllTimersAsync()
    expect(mocks.pendingActions).not.toHaveBeenCalled()
    expect(mocks.syncHomeScreen).not.toHaveBeenCalled()
    expect(mocks.takeLink).not.toHaveBeenCalled()
  })

  it("replays each Home Screen tap once even when drains overlap, then syncs the loaded machine", async () => {
    stop = startHomeScreenWidgets()
    placesStore.set({ places: [STUDIO] as never, sessions: new Map(), displays: new Set() })
    placesStore.set({ places: [{ ...STUDIO }] as never, sessions: new Map(), displays: new Set() })
    placesStore.set({ places: [{ ...STUDIO }] as never, sessions: new Map(), displays: new Set() })
    await vi.waitFor(() => {
      expect(file).toEqual([])
    })
    expect(mocks.applyWidgetAction).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => {
      expect(widgetsStore.get().get("studio")?.loaded).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.syncHomeScreen).toHaveBeenLastCalledWith(expect.stringContaining('"slug":"score"'), ["studio"], ["studio"])
  })

  it("drops Home Screen taps on reset state made before the widget's last reset, even on a cold start", async () => {
    const boundary = Date.now()
    const resetting = widget(2, 0)
    resetting.spec = { ...resetting.spec, reset: { every: "day", state: { home: 0 }, upcoming: [boundary + 86_400_000], last_at: boundary } }
    mocks.listWidgets.mockResolvedValue({ widgets: [resetting], unsupported: false })
    file = [
      { id: "stale", place: "studio", slug: "score", action: { type: "increment", path: "state.home" }, atMs: boundary - 1000 },
      { id: "kept", place: "studio", slug: "score", action: { type: "increment", path: "away" }, atMs: boundary - 1000 },
      { id: "fresh", place: "studio", slug: "score", action: { type: "increment", path: "home" }, atMs: boundary + 1000 },
    ]
    stop = startHomeScreenWidgets()
    placesStore.set({ places: [STUDIO] as never, sessions: new Map(), displays: new Set() })
    await vi.waitFor(() => {
      expect(file).toEqual([])
    })
    expect(mocks.applyWidgetAction.mock.calls.map((call) => (call[2] as { path: string }).path)).toEqual(["away", "home"])
  })

  it("drains and retries once when the Home Screen still holds taps for a machine", async () => {
    mocks.syncHomeScreen.mockResolvedValueOnce("deferred").mockResolvedValue("written")
    file = []
    stop = startHomeScreenWidgets()
    placesStore.set({ places: [STUDIO] as never, sessions: new Map(), displays: new Set() })
    await vi.waitFor(() => {
      expect(widgetsStore.get().get("studio")?.loaded).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => {
      expect(mocks.syncHomeScreen).toHaveBeenCalledTimes(2)
    })
  })

  it("stops syncing on builds without the widget extension", async () => {
    mocks.syncHomeScreen.mockResolvedValue("unavailable")
    file = []
    stop = startHomeScreenWidgets()
    placesStore.set({ places: [STUDIO] as never, sessions: new Map(), displays: new Set() })
    await vi.waitFor(() => {
      expect(widgetsStore.get().get("studio")?.loaded).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(500)
    widgetsStore.set(new Map(widgetsStore.get()))
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.syncHomeScreen).toHaveBeenCalledTimes(1)
  })
})
