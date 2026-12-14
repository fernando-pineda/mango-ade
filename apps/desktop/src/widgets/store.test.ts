import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listWidgets: vi.fn(),
  watchWidgets: vi.fn(),
  unwatchWidgets: vi.fn(),
  applyWidgetAction: vi.fn(),
  refreshWidget: vi.fn(),
  deleteWidget: vi.fn(),
  followLink: vi.fn(),
}))

vi.mock("./ipc", () => mocks)
vi.mock("./link", async (original) => ({ ...(await original<typeof import("./link")>()), followLink: mocks.followLink }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn(), addPluginListener: vi.fn() }))

import { performWidgetAction, removeWidget } from "./actions"
import { authoritativePlaces, homeScreenSnapshot, replayPendingActions } from "./home-screen"
import type { Widget, WidgetsEvent } from "./ipc"
import { applyWidgetsEvent, placeWidgets, refreshWidgets, retainWidgets, selectedWidgetStore, upsertWidget, widgetsStore } from "./store"

function widget(slug: string, revision: number, state: Record<string, number> = { home: 4 }): Widget {
  return { slug, spec: { title: slug, state, layout: { type: "text", content: "x" } }, createdByBot: 7, createdAtMs: 1, updatedAtMs: 2, revision, lastRefreshMs: null, lastError: null }
}

describe("widgets store", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    widgetsStore.set(new Map())
    selectedWidgetStore.set(null)
  })

  it("keeps the newest revision and drops deleted widgets", () => {
    upsertWidget("host", widget("b", 2))
    upsertWidget("host", widget("a", 1))
    upsertWidget("host", widget("b", 1))
    expect(placeWidgets("host").widgets.map((item) => [item.slug, item.revision])).toEqual([
      ["a", 1],
      ["b", 2],
    ])
    selectedWidgetStore.set({ place: "host", slug: "b" })
    applyWidgetsEvent("host", { type: "deleted", slug: "b" })
    expect(placeWidgets("host").widgets.map((item) => item.slug)).toEqual(["a"])
    expect(selectedWidgetStore.get()).toBeNull()
  })

  it("watches live, refreshes on resync and lets go of the watcher", async () => {
    const listener: { push: ((event: WidgetsEvent) => void) | null } = { push: null }
    mocks.watchWidgets.mockImplementation((_place: string, onEvent: (event: WidgetsEvent) => void) => {
      listener.push = onEvent
      return Promise.resolve(41)
    })
    mocks.listWidgets.mockResolvedValue({ widgets: [widget("a", 1)], unsupported: false })
    const release = retainWidgets("host")
    await vi.waitFor(() => {
      expect(placeWidgets("host").loaded).toBe(true)
    })
    listener.push?.({ type: "dataChanged", widget: widget("a", 2, { home: 9 }) })
    expect(placeWidgets("host").widgets[0]?.spec.state).toEqual({ home: 9 })
    mocks.listWidgets.mockResolvedValue({ widgets: [widget("a", 3), widget("c", 1)], unsupported: false })
    listener.push?.({ type: "resync" })
    await vi.waitFor(() => {
      expect(placeWidgets("host").widgets).toHaveLength(2)
    })
    release()
    expect(mocks.unwatchWidgets).toHaveBeenCalledWith(41)
  })

  it("updates state optimistically and keeps the daemon's answer", async () => {
    upsertWidget("host", widget("score", 1))
    const answer: { finish: ((value: Widget) => void) | null } = { finish: null }
    mocks.applyWidgetAction.mockReturnValue(
      new Promise<Widget>((resolve) => {
        answer.finish = resolve
      }),
    )
    const pending = performWidgetAction("host", widget("score", 1), { type: "increment", path: "home" })
    expect(placeWidgets("host").widgets[0]?.spec.state).toEqual({ home: 5 })
    answer.finish?.(widget("score", 2, { home: 5 }))
    await pending
    expect(placeWidgets("host").widgets[0]?.revision).toBe(2)
    expect(mocks.applyWidgetAction).toHaveBeenCalledWith("host", "score", { type: "increment", path: "home" })
  })

  it("rolls back to the daemon's widgets when an action fails", async () => {
    upsertWidget("host", widget("score", 1))
    mocks.applyWidgetAction.mockRejectedValue(new Error("state home is not a number"))
    mocks.listWidgets.mockResolvedValue({ widgets: [widget("score", 1)], unsupported: false })
    await expect(performWidgetAction("host", widget("score", 1), { type: "increment", path: "home" })).rejects.toThrow("not a number")
    expect(placeWidgets("host").widgets[0]?.spec.state).toEqual({ home: 4 })
  })

  it("routes navigation actions through Mango links without touching the daemon", async () => {
    await performWidgetAction("host", widget("mail", 1), { type: "open_bot", prompt: "Draft" })
    expect(mocks.followLink).toHaveBeenCalledWith("mango://bot/host/7?prompt=Draft", true)
    expect(mocks.applyWidgetAction).not.toHaveBeenCalled()
  })

  it("deletes a widget and forgets it", async () => {
    upsertWidget("host", widget("a", 1))
    mocks.deleteWidget.mockResolvedValue(undefined)
    await removeWidget("host", "a")
    expect(placeWidgets("host").widgets).toEqual([])
  })
})

describe("Home Screen sync", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    widgetsStore.set(new Map())
  })

  it("writes only machines whose widgets loaded, so the others keep their Home Screen copies", () => {
    upsertWidget("host", widget("b", 1))
    upsertWidget("host", widget("a", 1))
    widgetsStore.set(
      new Map(widgetsStore.get())
        .set("studio", { widgets: [], loaded: true, error: "offline", unsupported: false })
        .set("laptop", { widgets: [], loaded: false, error: null, unsupported: false }),
    )
    expect(authoritativePlaces(widgetsStore.get())).toEqual([])
    const host = placeWidgets("host")
    widgetsStore.set(new Map(widgetsStore.get()).set("host", { ...host, loaded: true }))
    const places = authoritativePlaces(widgetsStore.get())
    expect(places).toEqual(["host"])
    const snapshot = JSON.parse(homeScreenSnapshot(widgetsStore.get(), places, 99, "token-1")) as {
      version: number
      updatedAtMs: number
      linkToken: string
      widgets: { place: string; slug: string; createdByBot: number | null }[]
    }
    expect(snapshot.version).toBe(1)
    expect(snapshot.updatedAtMs).toBe(99)
    expect(snapshot.linkToken).toBe("token-1")
    expect(snapshot.widgets.map((entry) => [entry.place, entry.slug, entry.createdByBot])).toEqual([
      ["host", "a", 7],
      ["host", "b", 7],
    ])
  })

  it("acknowledges each tap once applied or refused, and keeps taps for unreachable machines for a day", async () => {
    mocks.applyWidgetAction
      .mockResolvedValueOnce(widget("score", 5, { home: 6 }))
      .mockRejectedValueOnce(new Error("no widget named gone"))
      .mockRejectedValueOnce(new Error("studio is not connected"))
      .mockRejectedValueOnce(new Error("studio is not connected"))
    const now = 2 * 24 * 60 * 60 * 1000
    const acked: string[] = []
    await replayPendingActions(
      [
        { id: "1", place: "host", slug: "score", action: { type: "increment", path: "home" }, atMs: now - 5 },
        { id: "2", place: "host", slug: "gone", action: { type: "toggle_state", path: "done" }, atMs: now - 10 },
        { id: "3", place: "studio", slug: "tasks", action: { type: "toggle_state", path: "done" }, atMs: now - 10 },
        { id: "4", place: "studio", slug: "tasks", action: { type: "toggle_state", path: "done" }, atMs: 1 },
      ],
      now,
      (place) => place === "host",
      (id) => {
        acked.push(id)
        return Promise.resolve()
      },
    )
    expect(mocks.applyWidgetAction).toHaveBeenCalledTimes(4)
    expect(placeWidgets("host").widgets[0]?.spec.state).toEqual({ home: 6 })
    expect(acked).toEqual(["1", "2", "4"])
  })

  it("takes a recreated widget even when its revision restarted", async () => {
    upsertWidget("host", { ...widget("score", 50, { home: 9 }), createdAtMs: 1 })
    upsertWidget("host", { ...widget("score", 1, { home: 0 }), createdAtMs: 2 })
    expect(placeWidgets("host").widgets[0]?.revision).toBe(1)
    upsertWidget("host", { ...widget("score", 40, { home: 3 }), createdAtMs: 1 })
    mocks.listWidgets.mockResolvedValue({ widgets: [{ ...widget("score", 1, { home: 0 }), createdAtMs: 2 }], unsupported: false })
    await refreshWidgets("host")
    expect(placeWidgets("host").widgets[0]?.createdAtMs).toBe(2)
  })

  it("keeps a newer revision when an older listing lands late", async () => {
    upsertWidget("host", widget("score", 3, { home: 9 }))
    mocks.listWidgets.mockResolvedValue({ widgets: [widget("score", 2, { home: 1 }), widget("new", 1)], unsupported: false })
    await refreshWidgets("host")
    expect(placeWidgets("host").widgets.map((item) => [item.slug, item.revision])).toEqual([
      ["new", 1],
      ["score", 3],
    ])
  })
})
