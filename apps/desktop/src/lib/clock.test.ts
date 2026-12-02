import { afterEach, describe, expect, it, vi } from "vitest"

import { CLOCK_TICK_MS } from "./clock"

function createDoc(initial: DocumentVisibilityState = "visible") {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get visibilityState() {
      return state
    },
    setVisibility(next: DocumentVisibilityState) {
      state = next
      for (const listener of listeners) listener()
    },
    addEventListener(event: string, listener: () => void) {
      if (event === "visibilitychange") listeners.add(listener)
    },
    removeEventListener(event: string, listener: () => void) {
      if (event === "visibilitychange") listeners.delete(listener)
    },
    listenerCount() {
      return listeners.size
    },
  }
}

describe("clock", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("shares one 30s timer across subscribers, pauses when hidden, and refreshes on visible", async () => {
    vi.useFakeTimers()
    const doc = createDoc("visible")
    vi.stubGlobal("document", doc)
    vi.resetModules()

    const setIntervalSpy = vi.spyOn(globalThis, "setInterval")
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval")
    const { subscribeClock } = await import("./clock")

    let callsA = 0
    let callsB = 0
    const unsubA = subscribeClock(() => {
      callsA += 1
    })
    const unsubB = subscribeClock(() => {
      callsB += 1
    })

    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).toHaveBeenLastCalledWith(expect.any(Function), CLOCK_TICK_MS)

    vi.advanceTimersByTime(CLOCK_TICK_MS)
    expect(callsA).toBe(1)
    expect(callsB).toBe(1)

    doc.setVisibility("hidden")
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(CLOCK_TICK_MS * 3)
    expect(callsA).toBe(1)
    expect(callsB).toBe(1)

    doc.setVisibility("visible")
    expect(callsA).toBe(2)
    expect(callsB).toBe(2)
    expect(setIntervalSpy).toHaveBeenCalledTimes(2)

    unsubA()
    expect(doc.listenerCount()).toBe(1)
    unsubB()
    expect(doc.listenerCount()).toBe(0)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)
  })
})
