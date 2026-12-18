import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  reconnectPlace: vi.fn(() => Promise.resolve()),
  setAppForeground: vi.fn(() => Promise.resolve()),
}))

import { reconnectPlace, setAppForeground, type PlaceSnapshot } from "@/lib/ipc"

import { offlineBannerMessage } from "./mobile-places"
import {
  optimisticPlaces,
  reconnectablePlaces,
  reconnectPlaces,
  RESUME_GRACE_MS,
  resumeGraceStore,
  subscribeForegroundRecovery,
  subscribeNetworkRecovery,
} from "./mobile-reconnect"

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

describe("foreground recovery", () => {
  type Listeners = Map<string, Set<() => void>>
  const windowListeners: Listeners = new Map()
  const documentListeners: Listeners = new Map()
  const state = { visibility: "visible", online: true }
  let places: PlaceSnapshot[] = []
  const listen = (listeners: Listeners) => ({
    addEventListener(type: string, listener: () => void) {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener))
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener)
    },
  })
  const fire = (listeners: Listeners, type: string) => {
    for (const listener of listeners.get(type) ?? []) listener()
  }
  const hide = () => {
    state.visibility = "hidden"
    fire(documentListeners, "visibilitychange")
  }
  const show = () => {
    state.visibility = "visible"
    fire(documentListeners, "visibilitychange")
    fire(windowListeners, "focus")
    fire(windowListeners, "pageshow")
  }
  const host = () => optimisticPlaces(places, resumeGraceStore.get())[0]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    vi.mocked(reconnectPlace).mockClear()
    vi.mocked(setAppForeground).mockClear()
    windowListeners.clear()
    documentListeners.clear()
    state.visibility = "visible"
    state.online = true
    places = [snapshot("host", CONNECTED), snapshot("lab", CONNECTED), snapshot("local", CONNECTED)]
    vi.stubGlobal("window", listen(windowListeners))
    vi.stubGlobal("document", {
      ...listen(documentListeners),
      get visibilityState() {
        return state.visibility
      },
    })
    vi.stubGlobal("navigator", {
      get onLine() {
        return state.online
      },
    })
  })

  afterEach(() => {
    resumeGraceStore.set(new Map())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("reconnects every remote machine that dropped while the app was in the background", () => {
    const unsubscribe = subscribeForegroundRecovery(() => places)
    hide()
    places = [
      snapshot("host", { kind: "lost", reason: "socket suspended" }),
      snapshot("lab", { kind: "unreachable", reason: "no route" }),
      snapshot("local", { kind: "lost", reason: "x" }),
    ]
    show()
    expect(vi.mocked(reconnectPlace).mock.calls).toEqual([["host"], ["lab"]])
    expect(vi.mocked(setAppForeground).mock.calls).toEqual([[true], [false], [true]])
    unsubscribe()
    expect(documentListeners.get("visibilitychange")?.size).toBe(0)
  })

  it("keeps a machine that was connected looking connected for the grace window only", () => {
    const unsubscribe = subscribeForegroundRecovery(() => places)
    hide()
    places = [snapshot("host", { kind: "connecting" })]
    show()

    const resumed = host
    expect(offlineBannerMessage(true, resumed())).toBeNull()
    expect(reconnectablePlaces(true, resumed())).toEqual({ now: [], stalling: [] })
    places = [snapshot("host", { kind: "lost", reason: "probe timed out" })]
    expect(offlineBannerMessage(true, resumed())).toBeNull()

    vi.advanceTimersByTime(RESUME_GRACE_MS - 1)
    expect(offlineBannerMessage(true, resumed())).toBeNull()
    vi.advanceTimersByTime(1)
    expect(resumeGraceStore.get().size).toBe(0)
    expect(offlineBannerMessage(true, resumed())).toBe("Connection lost — reconnecting…")
    expect(reconnectablePlaces(true, resumed())).toEqual({ now: ["host"], stalling: [] })
    unsubscribe()
  })

  it("never hides a real problem: offline devices, machines already down and fatal states", () => {
    const unsubscribe = subscribeForegroundRecovery(() => places)
    hide()
    state.online = false
    show()
    expect(resumeGraceStore.get().size).toBe(0)

    hide()
    state.online = true
    show()
    places = [snapshot("host", { kind: "connecting" })]
    expect(offlineBannerMessage(false, host())).toBe("Offline — reconnecting…")
    expect(reconnectablePlaces(false, host()).now).toEqual(["host"])
    places = [snapshot("host", { kind: "unsupported" })]
    expect(host()?.status.kind).toBe("unsupported")
    expect(offlineBannerMessage(true, host())).not.toBeNull()

    hide()
    places = [snapshot("host", { kind: "lost", reason: "dropped before leaving" })]
    show()
    expect(resumeGraceStore.get().has("host")).toBe(false)
    expect(offlineBannerMessage(true, host())).toBe("Connection lost — reconnecting…")
    unsubscribe()
  })

  it("starts one grace window per return, ignores focus changes and ends it when the app leaves again", () => {
    const unsubscribe = subscribeForegroundRecovery(() => places)
    fire(windowListeners, "blur")
    fire(windowListeners, "focus")
    expect(resumeGraceStore.get().size).toBe(0)
    expect(vi.mocked(setAppForeground).mock.calls).toEqual([[true]])
    show()
    expect(resumeGraceStore.get().size).toBe(0)
    hide()
    show()
    show()
    expect([...resumeGraceStore.get().keys()]).toEqual(["host", "lab"])
    hide()
    expect(resumeGraceStore.get().size).toBe(0)
    unsubscribe()
  })
})
