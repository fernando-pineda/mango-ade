import { describe, expect, it, vi } from "vitest"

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
  it("asks before closing by default and names how many sessions close", async () => {
    const app = await startApp()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:4", name: "agent", sessions: 2 })
    app.closeRequestStore.set(null)
    app.requestClose("host:5")
    expect(app.closeRequestStore.get()).toEqual({ key: "host:5", name: "worker", sessions: 1 })
  })

  it("keeps asking after a confirmed close fails", async () => {
    const app = await startApp()
    await expect(app.confirmClose("host:4")).rejects.toThrow()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toMatchObject({ key: "host:4" })
  })

  it("asks again after a restart even when an old don't-ask preference is stored", async () => {
    localStorage.setItem("mango.confirm-close.v1", "false")
    const app = await startApp()
    app.requestClose("host:4")
    expect(app.closeRequestStore.get()).toMatchObject({ key: "host:4" })
  })
})
