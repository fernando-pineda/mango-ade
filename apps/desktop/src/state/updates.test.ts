import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const DISMISSED_KEY = "mango.update-dismissed.v1"

type AppUpdateProgress = {
  phase: "downloading" | "verifying" | "installing" | "relaunching" | "error"
  tag: string
  progressPercent?: number | null
  downloadedBytes?: number | null
  totalBytes?: number | null
  message?: string | null
}

const mockLoadSettings = vi.fn<() => Promise<{ appVersion: string }>>()
const mockLatestRelease = vi.fn<() => Promise<string | null>>()
const mockInstallAppUpdate = vi.fn<(tag: string) => Promise<void>>()
const mockOnAppUpdateProgress = vi.fn<(handler: (progress: AppUpdateProgress) => void) => Promise<() => void>>()
const mockUpdateDaemon = vi.fn<(place: string, tag: string) => Promise<unknown>>()

vi.mock("@/lib/ipc", () => ({
  loadSettings: () => mockLoadSettings(),
  latestRelease: () => mockLatestRelease(),
  installAppUpdate: (tag: string) => mockInstallAppUpdate(tag),
  onAppUpdateProgress: (handler: (progress: AppUpdateProgress) => void) => mockOnAppUpdateProgress(handler),
  updateDaemon: (place: string, tag: string) => mockUpdateDaemon(place, tag),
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

async function waitForCall(fn: () => void) {
  let lastError: unknown
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    try {
      fn()
      return
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

const IDLE_INSTALL = { kind: "idle" } as const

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

describe("target daemon tags", () => {
  it("picks the newest valid candidate and normalizes the app version", async () => {
    const { targetDaemonTag } = await loadModule()

    expect(targetDaemonTag("1.3.0", "1.4.0", { kind: "release", tag: "v1.5.0" })).toBe("v1.5.0")
    expect(targetDaemonTag("1.3.0", "1.4.0", { kind: "release", tag: "1.3.5" })).toBe("v1.4.0")
    expect(targetDaemonTag("1.3.0", "1.4.0", null)).toBe("v1.4.0")
    expect(targetDaemonTag("1.3.0", "1.4.0", { kind: "none" })).toBe("v1.4.0")
    expect(targetDaemonTag("v1.3.0", "v1.4.0", null)).toBe("v1.4.0")
  })

  it("returns null when the daemon is already current or candidates are invalid", async () => {
    const { targetDaemonTag } = await loadModule()

    expect(targetDaemonTag("1.4.0", "1.4.0", null)).toBeNull()
    expect(targetDaemonTag("1.5.0", "1.4.0", { kind: "release", tag: "v1.4.0" })).toBeNull()
    expect(targetDaemonTag("1.0.0", "not-a-version", null)).toBeNull()
    expect(targetDaemonTag("1.0.0", "", null)).toBeNull()
  })
})

describe("updates store and checks", () => {
  beforeEach(() => {
    localStorage.removeItem(DISMISSED_KEY)
    mockLoadSettings.mockReset()
    mockLatestRelease.mockReset()
    mockInstallAppUpdate.mockReset()
    mockOnAppUpdateProgress.mockReset()
    mockUpdateDaemon.mockReset()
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
      appInstall: IDLE_INSTALL,
      daemonUpdates: {},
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
      appInstall: IDLE_INSTALL,
      daemonUpdates: {},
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

  it("keeps the toast tag while an install is active or failed", async () => {
    const { availableUpdateTag } = await loadModule()
    const base = {
      appVersion: "0.1.0",
      check: null,
      busy: false,
      dismissedTag: null,
      daemonUpdates: {},
    }

    expect(
      availableUpdateTag({
        ...base,
        appInstall: { kind: "busy", tag: "v0.2.0", phase: "downloading", progressPercent: null },
      }),
    ).toBe("v0.2.0")
    expect(
      availableUpdateTag({
        ...base,
        dismissedTag: "v0.2.0",
        appInstall: { kind: "error", tag: "v0.2.0", message: "checksum mismatch" },
      }),
    ).toBe("v0.2.0")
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

describe("app install", () => {
  beforeEach(() => {
    mockInstallAppUpdate.mockReset()
    mockOnAppUpdateProgress.mockReset()
  })

  it("deduplicates installs and follows progress through relaunching", async () => {
    const install = deferred<undefined>()
    const unlisten = vi.fn()
    const progressHandlers: ((event: AppUpdateProgress) => void)[] = []
    mockOnAppUpdateProgress.mockImplementation((handler) => {
      progressHandlers.push(handler)
      return Promise.resolve(unlisten)
    })
    mockInstallAppUpdate.mockReturnValue(install.promise)

    const { startAppUpdate, updatesStore } = await loadModule()
    const first = startAppUpdate("v0.2.0")
    const second = startAppUpdate("v0.2.0")

    expect(updatesStore.get().appInstall).toEqual({
      kind: "busy",
      tag: "v0.2.0",
      phase: "downloading",
      progressPercent: null,
    })
    await waitForCall(() => {
      expect(mockInstallAppUpdate).toHaveBeenCalledTimes(1)
    })

    progressHandlers[0]?.({ phase: "downloading", tag: "v0.2.0", progressPercent: 42 })
    expect(updatesStore.get().appInstall).toEqual({
      kind: "busy",
      tag: "v0.2.0",
      phase: "downloading",
      progressPercent: 42,
    })

    progressHandlers[0]?.({ phase: "verifying", tag: "v0.2.0", progressPercent: 100 })
    expect(updatesStore.get().appInstall).toEqual({
      kind: "busy",
      tag: "v0.2.0",
      phase: "verifying",
      progressPercent: 100,
    })

    progressHandlers[0]?.({ phase: "relaunching", tag: "v0.2.0" })
    install.resolve(undefined)
    await Promise.all([first, second])

    expect(updatesStore.get().appInstall).toEqual({
      kind: "busy",
      tag: "v0.2.0",
      phase: "relaunching",
      progressPercent: null,
    })
    expect(unlisten).not.toHaveBeenCalled()
  })

  it("records an error progress event and stops listening", async () => {
    const install = deferred<undefined>()
    const unlisten = vi.fn()
    const progressHandlers: ((event: AppUpdateProgress) => void)[] = []
    mockOnAppUpdateProgress.mockImplementation((handler) => {
      progressHandlers.push(handler)
      return Promise.resolve(unlisten)
    })
    mockInstallAppUpdate.mockReturnValue(install.promise)

    const { startAppUpdate, updatesStore } = await loadModule()
    const pending = startAppUpdate("v0.2.0")
    await waitForCall(() => {
      expect(mockInstallAppUpdate).toHaveBeenCalledTimes(1)
    })

    progressHandlers[0]?.({ phase: "error", tag: "v0.2.0", message: "checksum mismatch" })
    expect(updatesStore.get().appInstall).toEqual({
      kind: "error",
      tag: "v0.2.0",
      message: "checksum mismatch",
    })
    expect(unlisten).toHaveBeenCalledTimes(1)

    install.resolve(undefined)
    await pending
  })

  it("records a rejected install", async () => {
    const unlisten = vi.fn()
    mockOnAppUpdateProgress.mockResolvedValue(unlisten)
    mockInstallAppUpdate.mockRejectedValue(new Error("no bundle asset"))

    const { startAppUpdate, updatesStore } = await loadModule()
    await startAppUpdate("v0.2.0")

    expect(updatesStore.get().appInstall).toEqual({ kind: "error", tag: "v0.2.0", message: "no bundle asset" })
    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})

describe("daemon updates", () => {
  beforeEach(() => {
    mockUpdateDaemon.mockReset()
  })

  it("tracks the in-flight state and clears it when updated", async () => {
    const pending = deferred<unknown>()
    mockUpdateDaemon.mockReturnValue(pending.promise)

    const { startDaemonUpdate, updatesStore } = await loadModule()
    const run = startDaemonUpdate("host", "v1.5.0")
    expect(updatesStore.get().daemonUpdates).toEqual({ host: { kind: "updating", tag: "v1.5.0" } })

    pending.resolve({ kind: "updated", fromVersion: "1.4.0", toVersion: "1.5.0" })
    await run
    expect(mockUpdateDaemon).toHaveBeenCalledWith("host", "v1.5.0")
    expect(updatesStore.get().daemonUpdates).toEqual({})
  })

  it("clears the state when the daemon is already current", async () => {
    mockUpdateDaemon.mockResolvedValue({ kind: "alreadyCurrent", version: "1.5.0" })

    const { startDaemonUpdate, updatesStore } = await loadModule()
    await startDaemonUpdate("local", "v1.5.0")

    expect(updatesStore.get().daemonUpdates).toEqual({})
  })

  it("records unsupported daemons", async () => {
    mockUpdateDaemon.mockResolvedValue({ kind: "unsupported" })

    const { startDaemonUpdate, updatesStore } = await loadModule()
    await startDaemonUpdate("host", "v1.5.0")

    expect(updatesStore.get().daemonUpdates).toEqual({ host: { kind: "unsupported", tag: "v1.5.0" } })
  })

  it("records failures", async () => {
    mockUpdateDaemon.mockRejectedValue(new Error("connection lost"))

    const { startDaemonUpdate, updatesStore } = await loadModule()
    await startDaemonUpdate("host", "v1.5.0")

    expect(updatesStore.get().daemonUpdates).toEqual({
      host: { kind: "error", tag: "v1.5.0", message: "connection lost" },
    })
  })
})
