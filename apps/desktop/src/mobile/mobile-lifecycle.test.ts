import { describe, expect, it, vi } from "vitest"

import { subscribeMobileForeground } from "./mobile-lifecycle"

function createTarget() {
  const listeners = new Map<string, Set<() => void>>()
  return {
    addEventListener(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set<() => void>()
      set.add(listener)
      listeners.set(event, set)
    },
    removeEventListener(event: string, listener: () => void) {
      listeners.get(event)?.delete(listener)
    },
    emit(event: string) {
      for (const listener of listeners.get(event) ?? []) listener()
    },
    count(event: string) {
      return listeners.get(event)?.size ?? 0
    },
  }
}

describe("subscribeMobileForeground", () => {
  it("marks inactive on hidden visibility, pagehide, and blur, and active on visible/pageshow/focus", () => {
    const doc = createTarget()
    const win = createTarget()
    let visibilityState: DocumentVisibilityState = "visible"

    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState
      },
      addEventListener: doc.addEventListener.bind(doc),
      removeEventListener: doc.removeEventListener.bind(doc),
    })
    vi.stubGlobal("window", {
      addEventListener: win.addEventListener.bind(win),
      removeEventListener: win.removeEventListener.bind(win),
    })

    const states: boolean[] = []
    const unsubscribe = subscribeMobileForeground((active) => {
      states.push(active)
    })

    visibilityState = "hidden"
    doc.emit("visibilitychange")
    visibilityState = "visible"
    doc.emit("visibilitychange")
    win.emit("pagehide")
    win.emit("pageshow")
    win.emit("blur")
    win.emit("focus")

    expect(states).toEqual([false, true, false, true, false, true])

    unsubscribe()
    expect(doc.count("visibilitychange")).toBe(0)
    expect(win.count("pagehide")).toBe(0)
    expect(win.count("blur")).toBe(0)
    vi.unstubAllGlobals()
  })
})
