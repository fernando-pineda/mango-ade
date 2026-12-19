import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))
vi.mock("@/components/application/agent-avatar/agent-avatar", () => ({ renderAvatarPng: () => "data:image/png;base64,QVZBVEFS" }))

import { INITIAL_VIEW, liveStore, receive, reduce, toggleLive } from "./store"

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue(null)
  liveStore.set(INITIAL_VIEW)
})

describe("live control reducer", () => {
  it("follows the engine state", () => {
    expect(reduce(INITIAL_VIEW, { type: "state", state: "acting", goal: "send it", mode: "act", finalized: true, detail: null }).state).toBe("acting")
  })

  it("keeps the stage the engine reports while loading and clears it when switched off", () => {
    const loading = reduce(INITIAL_VIEW, { type: "state", state: "loading", goal: null, mode: "act", finalized: false, detail: "Loading the local model…" })
    expect(loading).toMatchObject({ state: "loading", detail: "Loading the local model…" })
    const on = reduce(loading, { type: "enabled", enabled: true })
    expect(on.detail).toBe("Loading the local model…")
    expect(reduce(on, { type: "enabled", enabled: false })).toMatchObject({ state: "idle", detail: null })
  })

  it("replaces voice model status per engine", () => {
    let view = reduce(INITIAL_VIEW, { type: "voice-model", status: { engine: "whisper_large_v3_turbo", state: "downloading", progress: 0.4 } })
    view = reduce(view, { type: "voice-model", status: { engine: "whisper_large_v3_turbo", state: "not_downloaded" } })
    expect(view.voice).toEqual([{ engine: "whisper_large_v3_turbo", state: "not_downloaded" }])
  })

  it("follows the on and off state the backend reports", () => {
    const on = reduce({ ...INITIAL_VIEW, state: "acting" }, { type: "enabled", enabled: true })
    expect(on.enabled).toBe(true)
    expect(on.state).toBe("acting")
    expect(reduce(on, { type: "enabled", enabled: false })).toMatchObject({ enabled: false, state: "idle" })
  })
})

describe("live control toggle", () => {
  it("turns on and off", async () => {
    mocks.invoke.mockResolvedValueOnce(true)
    await toggleLive()
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_set_enabled", { enabled: true })
    expect(liveStore.get()).toMatchObject({ enabled: true, pending: false })
    mocks.invoke.mockResolvedValueOnce(false)
    await toggleLive()
    expect(mocks.invoke).toHaveBeenLastCalledWith("live_control_set_enabled", { enabled: false })
    expect(liveStore.get().enabled).toBe(false)
  })

  it("stays off and shows why when turning on fails", async () => {
    mocks.invoke.mockRejectedValueOnce("microphone permission is missing")
    await toggleLive()
    expect(liveStore.get()).toMatchObject({ enabled: false, pending: false, detail: null, error: "microphone permission is missing" })
  })

  it("toggles from the global hotkey", async () => {
    mocks.invoke.mockResolvedValueOnce(true)
    receive({ type: "hotkey" })
    await vi.waitFor(() => {
      expect(liveStore.get().enabled).toBe(true)
    })
    expect(mocks.invoke).toHaveBeenCalledWith("live_control_set_enabled", { enabled: true })
  })

})
