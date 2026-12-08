import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  reconnectPlace: vi.fn(() => Promise.resolve()),
}))

import { reconnectPlace, type PlaceSnapshot } from "@/lib/ipc"

import { reconnectablePlaces, reconnectPlaces, subscribeNetworkRecovery } from "./mobile-reconnect"

function snapshot(place: string, status: PlaceSnapshot["status"]): PlaceSnapshot {
  return { place, label: place, status, sessions: [] }
}

const CONNECTED: PlaceSnapshot["status"] = { kind: "connected", daemonVersion: "1.11.0", display: false }

describe("reconnectablePlaces", () => {
  it("offers a reconnect at once for a lost or unreachable machine", () => {
    expect(reconnectablePlaces(true, snapshot("host", { kind: "lost", reason: "reset" }))).toEqual({
      now: ["host"],
      stalling: [],
    })
    expect(reconnectablePlaces(true, snapshot("host", { kind: "unreachable", reason: "no route" }))).toEqual({
      now: ["host"],
      stalling: [],
    })
  })

  it("holds a connecting machine as stalling so the action shows only after the threshold", () => {
    expect(reconnectablePlaces(true, snapshot("host", { kind: "connecting" }))).toEqual({ now: [], stalling: ["host"] })
  })

  it("offers nothing for a healthy, updating or incompatible machine, or the local one", () => {
    expect(reconnectablePlaces(true, snapshot("host", CONNECTED))).toEqual({ now: [], stalling: [] })
    expect(reconnectablePlaces(true, snapshot("host", { kind: "updating", targetVersion: "1.12.0" }))).toEqual({
      now: [],
      stalling: [],
    })
    expect(reconnectablePlaces(true, snapshot("host", { kind: "unsupported" }))).toEqual({ now: [], stalling: [] })
    expect(reconnectablePlaces(true, snapshot("local", { kind: "lost", reason: "x" }))).toEqual({ now: [], stalling: [] })
    expect(reconnectablePlaces(true, undefined)).toEqual({ now: [], stalling: [] })
  })

  it("lets the user force a fresh connection while the device reports it is offline", () => {
    expect(reconnectablePlaces(false, snapshot("host", CONNECTED))).toEqual({ now: ["host"], stalling: [] })
  })

  it("for a machine list, offers nothing while any remote machine is connected", () => {
    const places = [snapshot("host", { kind: "lost", reason: "x" }), snapshot("lab", CONNECTED)]
    expect(reconnectablePlaces(true, places)).toEqual({ now: [], stalling: [] })
    expect(reconnectablePlaces(true, [places[0] as PlaceSnapshot, snapshot("lab", { kind: "connecting" })])).toEqual({
      now: ["host"],
      stalling: ["lab"],
    })
  })
})

describe("reconnect requests", () => {
  const listeners = new Map<string, Set<() => void>>()

  beforeEach(() => {
    vi.mocked(reconnectPlace).mockClear()
    listeners.clear()
    vi.stubGlobal("window", {
      addEventListener(type: string, listener: () => void) {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(listener))
      },
      removeEventListener(type: string, listener: () => void) {
        listeners.get(type)?.delete(listener)
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("asks the backend to reconnect each place", () => {
    reconnectPlaces(["host", "lab"])
    expect(vi.mocked(reconnectPlace).mock.calls).toEqual([["host"], ["lab"]])
  })

  it("reconnects every disconnected remote machine when the network comes back", () => {
    const places = [
      snapshot("host", { kind: "unreachable", reason: "no route" }),
      snapshot("lab", CONNECTED),
      snapshot("edge", { kind: "updating", targetVersion: "1.12.0" }),
      snapshot("next", { kind: "connecting" }),
      snapshot("local", { kind: "lost", reason: "x" }),
    ]
    const unsubscribe = subscribeNetworkRecovery(() => places)
    for (const listener of listeners.get("online") ?? []) listener()
    expect(vi.mocked(reconnectPlace).mock.calls).toEqual([["host"]])
    unsubscribe()
    expect(listeners.get("online")?.size).toBe(0)
  })
})
