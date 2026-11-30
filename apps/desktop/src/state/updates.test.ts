import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const DISMISSED_KEY = "mango.update-dismissed.v1"

const mockLoadSettings = vi.fn<() => Promise<{ appVersion: string }>>()
const mockLatestRelease = vi.fn<() => Promise<string | null>>()

vi.mock("@/lib/ipc", () => ({
  loadSettings: () => mockLoadSettings(),
  latestRelease: () => mockLatestRelease(),
}))

async function loadModule() {
  vi.resetModules()
  return await import("./updates")
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("updates version comparison", () => {
  it("detects newer numeric semver tags and rejects equal, older, or invalid tags", async () => {
    const { isNewerVersion } = await loadModule()

    expect(isNewerVersion("v0.1.0", "0.1.0")).toBe(false)
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false)
    expect(isNewerVersion("v0.0.9", "0.1.0")).toBe(false)
    expect(isNewerVersion("v0.1.9", "0.2.0")).toBe(false)
    expect(isNewerVersion("v0.9.9", "1.0.0")).toBe(false)

    expect(isNewerVersion("v0.1.1", "0.1.0")).toBe(true)
    expect(isNewerVersion("v0.2.0", "0.1.0")).toBe(true)
    expect(isNewerVersion("v0.10.0", "0.1.0")).toBe(true)
    expect(isNewerVersion("v0.10.0", "0.2.0")).toBe(true)
    expect(isNewerVersion("v1.0.0", "0.9.9")).toBe(true)

    expect(isNewerVersion("v0.1.0-rc.1", "0.1.0")).toBe(false)
    expect(isNewerVersion("v0.1.0", "0.1.0-rc.1")).toBe(true)
    expect(isNewerVersion("v0.2.0-rc.10", "0.2.0-rc.2")).toBe(true)
    expect(isNewerVersion("v0.2.0-rc.2", "0.2.0-rc.10")).toBe(false)
    expect(isNewerVersion("v0.1.0+build.1", "0.1.0")).toBe(false)

    expect(isNewerVersion("", "0.1.0")).toBe(false)
    expect(isNewerVersion("latest", "0.1.0")).toBe(false)
    expect(isNewerVersion("nightly", "0.1.0")).toBe(false)
    expect(isNewerVersion("v0.2", "0.1.0")).toBe(false)
    expect(isNewerVersion("v0.2.x", "0.1.0")).toBe(false)
    expect(isNewerVersion(".1.0", "0.1.0")).toBe(false)
    expect(isNewerVersion("-1.0.0", "0.1.0")).toBe(false)
    expect(isNewerVersion("v1.2.3.4", "0.1.0")).toBe(false)
    expect(isNewerVersion("v01.0.0", "0.1.0")).toBe(false)
  })
})

describe("updates store and checks", () => {
  beforeEach(() => {
    localStorage.removeItem(DISMISSED_KEY)
    mockLoadSettings.mockReset()
    mockLatestRelease.mockReset()
    vi.useRealTimers()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("loads appVersion once, deduplicates concurrent checks, and updates state", async () => {
    const release = deferred<string | null>()
    mockLoadSettings.mockResolvedValue({ appVersion: "0.1.0" })
    mockLatestRelease.mockReturnValueOnce(release.promise)

    const { availableUpdateTag, checkForUpdates, updatesStore } = await loadModule()
    expect(updatesStore.get()).toEqual({
      appVersion: null,
      check: null,
      busy: false,
      dismissedTag: null,
    })

    const first = checkForUpdates()
    const second = checkForUpdates()
    expect(updatesStore.get().busy).toBe(true)
    expect(mockLatestRelease).toHaveBeenCalledTimes(1)
    expect(mockLoadSettings).toHaveBeenCalledTimes(1)

    release.resolve("v0.2.0")
    await Promise.all([first, second])

    expect(updatesStore.get()).toEqual({
      appVersion: "0.1.0",
      check: { kind: "release", tag: "v0.2.0" },
      busy: false,
      dismissedTag: null,
    })
    expect(availableUpdateTag(updatesStore.get())).toBe("v0.2.0")

    mockLatestRelease.mockResolvedValueOnce(null)
    await checkForUpdates()
    expect(mockLoadSettings).toHaveBeenCalledTimes(1)
    expect(updatesStore.get().check).toEqual({ kind: "none" })
    expect(availableUpdateTag(updatesStore.get())).toBeNull()
  })

  it("records errors without getting stuck busy and preserves concurrent dismiss", async () => {
    mockLoadSettings.mockResolvedValue({ appVersion: "0.1.0" })
    mockLatestRelease.mockRejectedValueOnce(new Error("GitHub answered 503"))

    const { checkForUpdates, dismissUpdate, updatesStore } = await loadModule()
    await checkForUpdates()

    expect(updatesStore.get().busy).toBe(false)
    expect(updatesStore.get().check).toEqual({ kind: "error", text: "GitHub answered 503" })

    const release = deferred<string | null>()
    mockLatestRelease.mockReturnValueOnce(release.promise)
    const pending = checkForUpdates()
    dismissUpdate("v0.2.0")
    release.resolve("v0.2.0")
    await pending

    expect(updatesStore.get().dismissedTag).toBe("v0.2.0")
  })

  it("persists dismissedTag in localStorage and re-shows on an even newer tag", async () => {
    localStorage.setItem(DISMISSED_KEY, "{not-valid-json")
    mockLoadSettings.mockResolvedValue({ appVersion: "0.1.0" })
    mockLatestRelease.mockResolvedValue("v0.2.0")

    const initial = await loadModule()
    expect(initial.updatesStore.get().dismissedTag).toBeNull()

    await initial.checkForUpdates()
    expect(initial.availableUpdateTag(initial.updatesStore.get())).toBe("v0.2.0")

    initial.dismissUpdate("v0.2.0")
    expect(localStorage.getItem(DISMISSED_KEY)).toBe(JSON.stringify("v0.2.0"))
    expect(initial.availableUpdateTag(initial.updatesStore.get())).toBeNull()

    const reloaded = await loadModule()
    expect(reloaded.updatesStore.get().dismissedTag).toBe("v0.2.0")

    await reloaded.checkForUpdates()
    expect(reloaded.availableUpdateTag(reloaded.updatesStore.get())).toBeNull()

    mockLatestRelease.mockResolvedValue("v0.3.0")
    await reloaded.checkForUpdates()
    expect(reloaded.availableUpdateTag(reloaded.updatesStore.get())).toBe("v0.3.0")
  })

  it("builds release URLs with encoded tags", async () => {
    const { releaseUrl } = await loadModule()
    expect(releaseUrl("v0.2.0")).toBe("https://github.com/fernando-pineda/mango-ade/releases/tag/v0.2.0")
    expect(releaseUrl("v0.2.0+hotfix 1")).toBe("https://github.com/fernando-pineda/mango-ade/releases/tag/v0.2.0%2Bhotfix%201")
  })

  it("schedules initial and periodic checks only while visible and cleans up", async () => {
    vi.useFakeTimers()
    const listeners = new Map<string, Set<() => void>>()
    const fakeDocument = {
      visibilityState: "hidden",
      addEventListener: (event: string, listener: () => void) => {
        const set = listeners.get(event) ?? new Set()
        set.add(listener)
        listeners.set(event, set)
      },
      removeEventListener: (event: string, listener: () => void) => {
        listeners.get(event)?.delete(listener)
      },
    }
    vi.stubGlobal("document", fakeDocument)

    mockLoadSettings.mockResolvedValue({ appVersion: "0.1.0" })
    mockLatestRelease.mockResolvedValue("v0.2.0")

    const { startUpdateChecks } = await loadModule()
    const stop = startUpdateChecks()

    await vi.advanceTimersByTimeAsync(5000)
    expect(mockLatestRelease).toHaveBeenCalledTimes(0)

    fakeDocument.visibilityState = "visible"
    for (const listener of listeners.get("visibilitychange") ?? []) listener()
    await vi.advanceTimersByTimeAsync(0)
    expect(mockLatestRelease).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(mockLatestRelease).toHaveBeenCalledTimes(2)

    stop()
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(mockLatestRelease).toHaveBeenCalledTimes(2)
  })
})