import { beforeEach, describe, expect, it, vi } from "vitest"

async function startApp() {
  vi.resetModules()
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
    localStorage.removeItem("mango.confirm-close.v1")
  })

  it("asks before closing by default and names how many sessions close", async () => {
    const app = await startApp()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:4", name: "agent", sessions: 2 })
    app.closeRequestStore.set(null)
    app.requestClose("host:5")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:5", name: "worker", sessions: 1 })
  })

  it("keeps asking when the confirmed close fails, even with Don't show again", async () => {
    const app = await startApp()
    await expect(app.confirmClose("host:4", true)).rejects.toThrow()
    expect(app.confirmCloseStore.get()).toBe(true)

    const restarted = await startApp()
    expect(restarted.confirmCloseStore.get()).toBe(true)
  })

  it("opens no dialog when the confirmation is off", async () => {
    const app = await startApp()
    app.confirmCloseStore.set(false)
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toBeNull()
  })

  it("keeps the Settings switch across restarts", async () => {
    const first = await startApp()
    first.confirmCloseStore.set(false)
    const second = await startApp()
    expect(second.confirmCloseStore.get()).toBe(false)

    second.confirmCloseStore.set(true)
    const third = await startApp()
    third.requestClose("host:4")
    expect(third.closeRequestStore.get()).toMatchObject({ key: "host:4" })
  })
})
