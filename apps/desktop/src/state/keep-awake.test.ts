import { beforeEach, describe, expect, it, vi } from "vitest"

type Status = { supported: boolean; active: boolean; issue: { kind: "cancelled" } | { kind: "failed"; message: string } | null }

const mockStatus = vi.fn<() => Promise<Status>>()
const mockSet = vi.fn<(active: boolean) => Promise<Status>>()

vi.mock("@/lib/ipc", () => ({
  keepAwakeStatus: () => mockStatus(),
  keepAwakeSet: (active: boolean) => mockSet(active),
}))

async function loadModule() {
  vi.resetModules()
  return await import("./keep-awake")
}

beforeEach(() => {
  mockStatus.mockReset()
  mockSet.mockReset()
})

describe("keep awake", () => {
  it("loads the native status", async () => {
    mockStatus.mockResolvedValue({ supported: true, active: true, issue: null })
    const { keepAwakeStore, loadKeepAwake } = await loadModule()
    await loadKeepAwake()
    expect(keepAwakeStore.get()).toEqual({ supported: true, active: true, issue: null, pending: false })
  })

  it("toggles once while a change is in flight", async () => {
    mockStatus.mockResolvedValue({ supported: true, active: false, issue: null })
    let finish!: (status: Status) => void
    mockSet.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { keepAwakeStore, loadKeepAwake, toggleKeepAwake } = await loadModule()
    await loadKeepAwake()
    const first = toggleKeepAwake()
    expect(keepAwakeStore.get().pending).toBe(true)
    await toggleKeepAwake()
    expect(mockSet).toHaveBeenCalledTimes(1)
    expect(mockSet).toHaveBeenCalledWith(true)
    finish({ supported: true, active: true, issue: null })
    await first
    expect(keepAwakeStore.get()).toEqual({ supported: true, active: true, issue: null, pending: false })
  })

  it("does not let a late status load end an in-flight toggle", async () => {
    let answer!: (status: Status) => void
    mockStatus.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    mockSet.mockReturnValue(new Promise(() => undefined))
    const { keepAwakeStore, loadKeepAwake, toggleKeepAwake } = await loadModule()
    const loading = loadKeepAwake()
    void toggleKeepAwake()
    answer({ supported: true, active: false, issue: null })
    await loading
    expect(keepAwakeStore.get().pending).toBe(true)
  })

  it("stays off and keeps the reason when authorization is cancelled", async () => {
    mockStatus.mockResolvedValue({ supported: true, active: false, issue: null })
    mockSet.mockResolvedValue({ supported: true, active: false, issue: { kind: "cancelled" } })
    const { keepAwakeStore, loadKeepAwake, toggleKeepAwake } = await loadModule()
    await loadKeepAwake()
    await toggleKeepAwake()
    expect(keepAwakeStore.get()).toEqual({ supported: true, active: false, issue: { kind: "cancelled" }, pending: false })
  })

  it("keeps the last state and reports a failed call", async () => {
    mockStatus.mockResolvedValue({ supported: true, active: true, issue: null })
    mockSet.mockRejectedValue(new Error("ipc down"))
    const { keepAwakeStore, loadKeepAwake, toggleKeepAwake } = await loadModule()
    await loadKeepAwake()
    await toggleKeepAwake()
    expect(mockSet).toHaveBeenCalledWith(false)
    expect(keepAwakeStore.get()).toEqual({ supported: true, active: true, issue: { kind: "failed", message: "ipc down" }, pending: false })
  })
})
