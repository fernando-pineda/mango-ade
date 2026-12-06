import { beforeEach, describe, expect, it, vi } from "vitest"

async function startApp(closeSession = vi.fn<(place: string, id: number) => Promise<void>>(() => Promise.resolve())) {
  vi.resetModules()
  vi.doMock("@/lib/ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ipc")>()), closeSession }))
  const places = await import("@/state/places")
  places.placesStore.set({
    places: [],
    sessions: new Map([
      [
        "host:4",
        {
          key: "host:4",
          place: "host",
          placeLabel: "vps",
          parentKey: null,
          agentKey: "host:4",
          session: { id: 4, parent: null, name: "agent", cwd: "/", state: null, statusText: null, lastActivityMs: 0, program: null, running: true, mobileViewing: false, ownerBot: null },
        },
      ],
      [
        "host:5",
        {
          key: "host:5",
          place: "host",
          placeLabel: "vps",
          parentKey: "host:4",
          agentKey: "host:4",
          session: { id: 5, parent: 4, name: "worker", cwd: "/", state: null, statusText: null, lastActivityMs: 0, program: null, running: true, mobileViewing: false, ownerBot: null },
        },
      ],
    ]),
    displays: new Set(),
  })
  return await import("./close-confirmation")
}

describe("close confirmation", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it("asks before closing and names how many sessions close", async () => {
    const app = await startApp()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:4", name: "agent", sessions: 2 })
    app.closeRequestStore.set(null)
    app.requestClose("host:5")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:5", name: "worker", sessions: 1 })
  })

  it("opens no dialog for a session that is gone", async () => {
    const app = await startApp()
    app.requestClose("host:99")
    expect(app.closeRequestStore.get()).toBeNull()
  })

  it("closes the session once confirmed", async () => {
    const closeSession = vi.fn<(place: string, id: number) => Promise<void>>(() => Promise.resolve())
    const app = await startApp(closeSession)
    await app.confirmClose("host:5")
    expect(closeSession).toHaveBeenCalledExactlyOnceWith("host", 5)
  })

  it("keeps asking when the confirmed close fails", async () => {
    const closeSession = vi.fn<(place: string, id: number) => Promise<void>>(() => Promise.reject(new Error("refused")))
    const app = await startApp(closeSession)
    await expect(app.confirmClose("host:4")).rejects.toThrow("refused")
    app.closeRequestStore.set(null)
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toMatchObject({ key: "host:4" })
  })

  it("ignores a stored preference that turned the confirmation off", async () => {
    localStorage.setItem("mango.confirm-close.v1", "false")
    const app = await startApp()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toMatchObject({ key: "host:4" })
  })
})
