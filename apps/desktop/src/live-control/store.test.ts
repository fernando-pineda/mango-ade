import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import { step } from "./fixtures"
import { INITIAL_VIEW, answer, applyOverlay, escapeWatcher, isActive, latency, liveStore, reduce, runText, setInput, toggleHud, toggleMute, type Annotation } from "./store"

const note: Annotation = { op: "annotate", id: 3, kind: "note", rect: { x: 1, y: 2, w: 3, h: 4 }, label: "Score 3-1" }

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue(null)
  liveStore.set(INITIAL_VIEW)
})

describe("live control reducer", () => {
  it("tracks state, goal and finalization from the engine", () => {
    const view = reduce(INITIAL_VIEW, { type: "state", state: "holding", goal: "escribe a Ana", mode: "act", finalized: false, detail: "Waiting for you to finish speaking" })
    expect(view.state).toBe("holding")
    expect(view.goal).toBe("escribe a Ana")
    expect(view.finalized).toBe(false)
    expect(isActive(view.state)).toBe(true)
    expect(isActive("done")).toBe(false)
  })

  it("keeps the confirmation only while confirming", () => {
    const asking = reduce(INITIAL_VIEW, { type: "confirmation", reason: "Typing into a password field", actions: [{ type: "type" }] })
    const confirming = reduce(asking, { type: "state", state: "confirming", goal: "sign in", mode: "act", finalized: true, detail: null })
    expect(confirming.confirmation?.reason).toBe("Typing into a password field")
    expect(reduce(confirming, { type: "state", state: "acting", goal: "sign in", mode: "act", finalized: true, detail: null }).confirmation).toBeNull()
  })

  it("adds, replaces, dismisses and clears overlay annotations", () => {
    const one = applyOverlay([], note)
    expect(applyOverlay(one, { ...note, label: "Score 4-1" })).toEqual([{ ...note, label: "Score 4-1" }])
    expect(applyOverlay(one, { op: "dismiss", id: 3 })).toEqual([])
    expect(applyOverlay(one, { op: "cursor", at: { x: 1, y: 1 }, glide_ms: 160 })).toBe(one)
    expect(applyOverlay(one, { op: "clear" })).toEqual([])
  })

  it("caps the timeline and replaces voice model status per engine", () => {
    let view = INITIAL_VIEW
    for (let index = 0; index < 205; index++) view = reduce(view, { type: "step", step: step({ step: index }) })
    expect(view.steps).toHaveLength(200)
    expect(view.steps[0]?.step).toBe(5)
    view = reduce(view, { type: "voice-model", status: { engine: "parakeet_tdt_v3", state: "downloading", progress: 0.4 } })
    view = reduce(view, { type: "voice-model", status: { engine: "parakeet_tdt_v3", state: "ready" } })
    expect(view.voice).toEqual([{ engine: "parakeet_tdt_v3", state: "ready" }])
  })
})

describe("latency telemetry", () => {
  it("averages the recent non-cancelled steps", () => {
    const numbers = latency([step({ serverMs: 40, totalMs: 400 }), step({ serverMs: 60, totalMs: 600 }), step({ cancelled: true, totalMs: 5 }), step({ escalated: true, model: "inkling-2-small", serverMs: null, totalMs: 500 })])
    expect(numbers).toEqual({ serverMs: 50, totalMs: 500, stepsPerSecond: 2, model: "inkling-2-small", escalated: true })
    expect(latency([])).toEqual({ serverMs: null, totalMs: null, stepsPerSecond: null, model: null, escalated: false })
  })
})

describe("live control actions", () => {
  it("starts a goal when idle and steers while a goal runs", async () => {
    await runText("  entra a mi correo  ")
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_start", { goal: "entra a mi correo", mode: "act" })
    liveStore.set({ ...liveStore.get(), goal: "entra a mi correo", state: "acting" })
    await runText("mejor abre Outlook")
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_steer", { text: "mejor abre Outlook" })
    await runText("   ")
    expect(mocks.invoke).toHaveBeenCalledTimes(2)
  })

  it("switches between voice and typing, and mute stops the microphone", async () => {
    await setInput("voice")
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_voice_start")
    await toggleMute()
    expect(liveStore.get().muted).toBe(true)
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_voice_stop")
    mocks.invoke.mockRejectedValueOnce("microphone permission is missing")
    await toggleMute()
    expect(liveStore.get().error).toBe("microphone permission is missing")
  })

  it("falls back to typing when the microphone cannot start", async () => {
    mocks.invoke.mockRejectedValueOnce("Download Parakeet TDT v3 in Settings first")
    await setInput("voice")
    expect(liveStore.get().input).toBe("typing")
    expect(liveStore.get().error).toBe("Download Parakeet TDT v3 in Settings first")
  })

  it("answers the safety guard", async () => {
    liveStore.set({ ...liveStore.get(), confirmation: { reason: "Send", actions: [] } })
    await answer(true)
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_confirm", { approve: true })
    expect(liveStore.get().confirmation).toBeNull()
  })
})

describe("keys and windows", () => {
  it("fires the emergency stop only on a second Esc within one second", () => {
    const pressed = escapeWatcher()
    expect(pressed(0)).toBe(false)
    expect(pressed(1500)).toBe(false)
    expect(pressed(2300)).toBe(true)
    expect(pressed(2400)).toBe(false)
  })

  it("follows the HUD window the backend opens and closes", async () => {
    mocks.invoke.mockResolvedValueOnce(true)
    await toggleHud()
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_toggle_hud")
    expect(liveStore.get().hudOpen).toBe(true)
    liveStore.set(reduce(liveStore.get(), { type: "hud", open: false }))
    expect(liveStore.get().hudOpen).toBe(false)
  })
})
