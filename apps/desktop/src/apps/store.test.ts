import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  listApps: vi.fn(),
  createApp: vi.fn(),
  updateApp: vi.fn(),
  deleteApp: vi.fn(),
  watchApps: vi.fn(),
  unwatchApps: vi.fn(),
  getBackendStatus: vi.fn(),
  restartBackend: vi.fn(),
}))

import { appFixture } from "./fixtures"
import { createApp, getBackendStatus, listApps, unwatchApps, watchApps, type AppsEvent } from "./ipc"
import {
  applyAppsEvent,
  appsStore,
  backendStatusStore,
  onBackendEvent,
  createApp as create,
  filterApps,
  liveWatchers,
  placeApps,
  refreshApps,
  retainApps,
  selectedAppStore,
  upsertApp,
} from "./store"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.mocked(listApps).mockReset()
  vi.mocked(watchApps).mockReset()
  vi.mocked(unwatchApps).mockReset()
  appsStore.set(new Map())
  selectedAppStore.set(null)
})

describe("apps store", () => {
  it("keeps the newest version of an app sorted by name", () => {
    upsertApp("local", appFixture("zeta", { name: "Zeta", updatedAtMs: 5 }))
    upsertApp("local", appFixture("alpha", { name: "Alpha" }))
    upsertApp("local", appFixture("zeta", { name: "Old", updatedAtMs: 4 }))
    expect(placeApps("local").apps.map((app) => app.name)).toEqual(["Alpha", "Zeta"])
    upsertApp("local", appFixture("zeta", { name: "Zeta 2", updatedAtMs: 6 }))
    expect(placeApps("local").apps.map((app) => app.name)).toEqual(["Alpha", "Zeta 2"])
  })

  it("filters by name, id, description and tags", () => {
    const apps = [appFixture("water-log", { name: "Water", tags: ["health"] }), appFixture("budget", { description: "Monthly money" })]
    expect(filterApps(apps, "HEALTH").map((app) => app.slug)).toEqual(["water-log"])
    expect(filterApps(apps, "money").map((app) => app.slug)).toEqual(["budget"])
    expect(filterApps(apps, " ")).toHaveLength(2)
  })

  it("ignores a stale listing that lands after a newer one", async () => {
    let first: (value: Awaited<ReturnType<typeof listApps>>) => void = () => {}
    vi.mocked(listApps).mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
    vi.mocked(listApps).mockResolvedValueOnce({ apps: [appFixture("new")], unsupported: false })
    const stale = refreshApps("local")
    await refreshApps("local")
    first({ apps: [appFixture("old")], unsupported: false })
    await stale
    expect(placeApps("local").apps.map((app) => app.slug)).toEqual(["new"])
  })

  it("applies live events and clears the selection of a removed app", async () => {
    selectedAppStore.set({ place: "local", slug: "notes" })
    applyAppsEvent("local", { type: "changed", app: appFixture("notes") })
    expect(placeApps("local").apps).toHaveLength(1)
    applyAppsEvent("local", { type: "removed", slug: "notes" })
    expect(placeApps("local").apps).toHaveLength(0)
    expect(selectedAppStore.get()).toBeNull()
    vi.mocked(listApps).mockResolvedValue({ apps: [appFixture("again")], unsupported: false })
    applyAppsEvent("local", { type: "resync" })
    await flush()
    expect(placeApps("local").apps.map((app) => app.slug)).toEqual(["again"])
  })

  it("opens one watch per machine while in use and closes it when the last user leaves", async () => {
    vi.mocked(listApps).mockResolvedValue({ apps: [], unsupported: false })
    let onEvent: (event: AppsEvent) => void = () => {}
    vi.mocked(watchApps).mockImplementation((_place, listener) => {
      onEvent = listener
      return Promise.resolve(7)
    })
    const releaseA = retainApps("local")
    const releaseB = retainApps("local")
    await flush()
    await flush()
    expect(watchApps).toHaveBeenCalledTimes(1)
    onEvent({ type: "changed", app: appFixture("live") })
    expect(placeApps("local").apps.map((app) => app.slug)).toEqual(["live"])
    releaseA()
    expect(unwatchApps).not.toHaveBeenCalled()
    releaseB()
    expect(unwatchApps).toHaveBeenCalledWith(7)
    expect(liveWatchers().has("local")).toBe(false)
  })

  it("does not retry the watch on a machine whose daemon has no apps", async () => {
    vi.useFakeTimers()
    vi.mocked(watchApps).mockRejectedValue(new Error("unsupported"))
    vi.mocked(listApps).mockResolvedValue({ apps: [], unsupported: true })
    const release = retainApps("old-vps")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(watchApps).toHaveBeenCalledTimes(1)
    expect(placeApps("old-vps").unsupported).toBe(true)
    release()
    vi.useRealTimers()
  })

  it("subscribes before listing and keeps events that land while the listing is in flight", async () => {
    const order: string[] = []
    let answer: (value: Awaited<ReturnType<typeof listApps>>) => void = () => {}
    let onEvent: (event: AppsEvent) => void = () => {}
    vi.mocked(watchApps).mockImplementation((_place, listener) => {
      order.push("watch")
      onEvent = listener
      return Promise.resolve(3)
    })
    vi.mocked(listApps).mockImplementation(() => {
      order.push("list")
      return new Promise((resolve) => (answer = resolve))
    })
    const release = retainApps("vps")
    await flush()
    onEvent({ type: "changed", app: appFixture("born", { updatedAtMs: 9 }) })
    onEvent({ type: "changed", app: appFixture("edited", { name: "New", updatedAtMs: 9 }) })
    onEvent({ type: "removed", slug: "gone" })
    answer({ apps: [appFixture("edited", { name: "Old", updatedAtMs: 5 }), appFixture("gone"), appFixture("kept")], unsupported: false })
    await flush()
    expect(order).toEqual(["watch", "list"])
    expect(placeApps("vps").apps.map((app) => `${app.slug}:${app.name}`)).toEqual(["born:born", "kept:kept", "edited:New"])
    release()
  })

  it("selects an app right after creating it", async () => {
    vi.mocked(createApp).mockResolvedValue(appFixture("fresh"))
    await create("local", { slug: "fresh", name: "Fresh", files: [] })
    expect(selectedAppStore.get()).toEqual({ place: "local", slug: "fresh" })
    expect(placeApps("local").apps.map((app) => app.slug)).toEqual(["fresh"])
  })
})

describe("backend events", () => {
  it("tracks the newest backend status per app and forgets it with the backend", () => {
    backendStatusStore.set(new Map())
    applyAppsEvent("local", { type: "backendStatus", slug: "feed", status: { state: "running", error: null, updatedAtMs: 5 } })
    applyAppsEvent("local", { type: "backendStatus", slug: "feed", status: { state: "building", error: null, updatedAtMs: 4 } })
    applyAppsEvent("vps", { type: "backendStatus", slug: "feed", status: { state: "failed", error: "cargo build failed", updatedAtMs: 6 } })
    expect(backendStatusStore.get().get("local/feed")?.state).toBe("running")
    expect(backendStatusStore.get().get("vps/feed")?.state).toBe("failed")
    applyAppsEvent("local", { type: "changed", app: appFixture("feed", { hasBackend: false, updatedAtMs: 7 }) })
    expect(backendStatusStore.get().has("local/feed")).toBe(false)
    applyAppsEvent("vps", { type: "removed", slug: "feed" })
    expect(backendStatusStore.get().size).toBe(0)
  })

  it("reloads backend status after a resync so a lost event cannot leave it stale", async () => {
    backendStatusStore.set(new Map([["local/feed", { state: "building" as const, error: null, updatedAtMs: 1 }]]))
    vi.mocked(listApps).mockResolvedValue({ apps: [appFixture("feed", { hasBackend: true }), appFixture("notes")], unsupported: false })
    vi.mocked(getBackendStatus).mockResolvedValue({ state: "running", error: null, updatedAtMs: 9 })
    applyAppsEvent("local", { type: "resync" })
    await flush()
    await flush()
    expect(getBackendStatus).toHaveBeenCalledTimes(1)
    expect(getBackendStatus).toHaveBeenCalledWith("local", "feed")
    expect(backendStatusStore.get().get("local/feed")?.state).toBe("running")
  })

  it("hands pushed backend events to listeners with their place and app", () => {
    const seen: string[] = []
    const stop = onBackendEvent((place, slug, event, data) => seen.push(`${place}/${slug}/${event}/${data}`))
    applyAppsEvent("local", { type: "backendEvent", slug: "feed", event: "tick", data: '{"n":1}' })
    stop()
    applyAppsEvent("local", { type: "backendEvent", slug: "feed", event: "tick", data: '{"n":2}' })
    expect(seen).toEqual(['local/feed/tick/{"n":1}'])
  })
})
