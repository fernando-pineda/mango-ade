import { describe, expect, it, vi } from "vitest"

import { computeVisualViewportMetrics, lockMobileViewport } from "./mobile-viewport"

type FakeViewport = EventTarget & { height: number; offsetTop: number }

function setup({ height, offsetTop, innerHeight }: { height: number; offsetTop: number; innerHeight: number }) {
  const visualViewport: FakeViewport = Object.assign(new EventTarget(), { height, offsetTop })
  const frames = new Map<number, () => void>()
  let nextFrame = 1
  const win = Object.assign(new EventTarget(), {
    innerHeight,
    scrollX: 0,
    scrollY: 0,
    visualViewport,
    scrollTo: vi.fn(),
    requestAnimationFrame: (callback: () => void) => {
      frames.set(nextFrame, callback)
      return nextFrame++
    },
    cancelAnimationFrame: (id: number) => {
      frames.delete(id)
    },
  })
  const properties = new Map<string, string>()
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  }
  const flush = () => {
    const pending = [...frames.values()]
    frames.clear()
    pending.forEach((callback) => {
      callback()
    })
  }
  return { visualViewport, win, root, properties, frames, flush }
}

describe("computeVisualViewportMetrics", () => {
  it("never moves the shell down while the keyboard is closed", () => {
    expect(computeVisualViewportMetrics({ height: 844, offsetTop: 320 }, 844)).toEqual({ top: 0, height: 844, keyboardInset: 0 })
  })

  it("clamps a runaway offsetTop to the keyboard height", () => {
    expect(computeVisualViewportMetrics({ height: 480, offsetTop: 900 }, 844)).toEqual({ top: 364, height: 480, keyboardInset: 364 })
    expect(computeVisualViewportMetrics({ height: 480, offsetTop: -40 }, 844)).toEqual({ top: 0, height: 480, keyboardInset: 364 })
  })

  it("falls back to the window height without a visual viewport", () => {
    expect(computeVisualViewportMetrics(null, 844)).toEqual({ top: 0, height: 844, keyboardInset: 0 })
  })
})

describe("lockMobileViewport", () => {
  it("publishes the viewport height and marks the shell immediately", () => {
    const { win, root, properties } = setup({ height: 480, offsetTop: 0, innerHeight: 844 })
    lockMobileViewport(win as unknown as Window, root as unknown as HTMLElement)
    expect(root.dataset.mobileShell).toBe("true")
    expect(properties.get("--mobile-vv-height")).toBe("480px")
    expect(properties.get("--mobile-vv-top")).toBe("0px")
  })

  it("coalesces a burst of keyboard events into one update per frame", () => {
    const { win, root, visualViewport, properties, frames, flush } = setup({ height: 844, offsetTop: 0, innerHeight: 844 })
    lockMobileViewport(win as unknown as Window, root as unknown as HTMLElement)
    visualViewport.height = 480
    visualViewport.offsetTop = 364
    visualViewport.dispatchEvent(new Event("resize"))
    visualViewport.dispatchEvent(new Event("scroll"))
    win.dispatchEvent(new Event("scroll"))
    expect(frames.size).toBe(1)
    expect(properties.get("--mobile-vv-height")).toBe("844px")
    flush()
    expect(properties.get("--mobile-vv-height")).toBe("480px")
    expect(properties.get("--mobile-vv-top")).toBe("364px")
  })

  it("keeps the shell at the top once the keyboard closes even if offsetTop is stale", () => {
    const { win, root, visualViewport, properties, flush } = setup({ height: 480, offsetTop: 364, innerHeight: 844 })
    lockMobileViewport(win as unknown as Window, root as unknown as HTMLElement)
    visualViewport.height = 844
    visualViewport.offsetTop = 300
    visualViewport.dispatchEvent(new Event("resize"))
    flush()
    expect(properties.get("--mobile-vv-top")).toBe("0px")
    expect(properties.get("--mobile-vv-height")).toBe("844px")
  })

  it("resets document scroll and cleans up listeners, frames and properties", () => {
    const { win, root, visualViewport, properties, frames, flush } = setup({ height: 480, offsetTop: 0, innerHeight: 844 })
    const dispose = lockMobileViewport(win as unknown as Window, root as unknown as HTMLElement)
    win.scrollY = 120
    win.dispatchEvent(new Event("scroll"))
    flush()
    expect(win.scrollTo).toHaveBeenCalledWith(0, 0)
    visualViewport.dispatchEvent(new Event("resize"))
    expect(frames.size).toBe(1)
    dispose()
    expect(frames.size).toBe(0)
    expect(root.dataset.mobileShell).toBeUndefined()
    expect(properties.size).toBe(0)
    visualViewport.dispatchEvent(new Event("resize"))
    win.dispatchEvent(new Event("scroll"))
    expect(frames.size).toBe(0)
  })
})
