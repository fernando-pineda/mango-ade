import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { nextStick, STICK_DISTANCE_PX, trackStickToBottom } from "./stick-to-bottom"

describe("nextStick", () => {
  const settled = { top: 1000, height: 600, scrollHeight: 1600 }

  it("unpins on any upward scroll, even within the stick distance", () => {
    expect(nextStick(true, settled, { ...settled, top: 960 })).toBe(false)
  })

  it("re-pins when the user scrolls back within the stick distance", () => {
    const reading = { top: 400, height: 600, scrollHeight: 1600 }
    expect(nextStick(false, reading, { ...reading, top: 1000 - STICK_DISTANCE_PX + 1 })).toBe(true)
    expect(nextStick(false, reading, { ...reading, top: 500 })).toBe(false)
  })

  it("ignores scroll events caused by the viewport resizing", () => {
    const reading = { top: 400, height: 600, scrollHeight: 1600 }
    expect(nextStick(false, reading, { top: 700, height: 900, scrollHeight: 1600 })).toBe(false)
    expect(nextStick(true, settled, { top: 700, height: 300, scrollHeight: 1600 })).toBe(true)
  })

  it("ignores scroll events caused by the content shrinking", () => {
    expect(nextStick(true, settled, { top: 900, height: 600, scrollHeight: 1500 })).toBe(true)
  })

  it("still unpins on an upward scroll while the content grows", () => {
    expect(nextStick(true, settled, { top: 900, height: 600, scrollHeight: 1700 })).toBe(false)
  })
})

type Callback = () => void

function setup() {
  const observers: { callback: Callback; targets: unknown[]; disconnected: boolean }[] = []
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly entry: { callback: Callback; targets: unknown[]; disconnected: boolean }
      constructor(callback: Callback) {
        this.entry = { callback, targets: [], disconnected: false }
        observers.push(this.entry)
      }
      observe(target: unknown) {
        this.entry.targets.push(target)
      }
      disconnect() {
        this.entry.disconnected = true
      }
    },
  )
  const listeners = new Map<string, Callback>()
  const element = {
    scrollTop: 0,
    clientHeight: 600,
    scrollHeight: 1600,
    firstElementChild: {},
    addEventListener: (type: string, listener: Callback) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    scrollTo: vi.fn((options: { top: number }) => {
      element.scrollTop = Math.min(options.top, element.scrollHeight - element.clientHeight)
    }),
  }
  const scrollBy = (top: number) => {
    element.scrollTop = top
    listeners.get("scroll")?.()
  }
  const resizeViewport = (height: number) => {
    element.clientHeight = height
    element.scrollTop = Math.min(element.scrollTop, element.scrollHeight - element.clientHeight)
    listeners.get("scroll")?.()
    observers.forEach((observer) => {
      observer.callback()
    })
  }
  return { element, observers, listeners, scrollBy, resizeViewport }
}

describe("trackStickToBottom", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("starts pinned to the bottom and observes the viewport and its content", () => {
    const { element, observers } = setup()
    trackStickToBottom(element as unknown as HTMLElement)
    expect(element.scrollTop).toBe(1000)
    expect(observers[0]?.targets).toEqual([element, element.firstElementChild])
  })

  it("keeps a reader who scrolled up anchored when the keyboard opens and closes", () => {
    const { element, scrollBy, resizeViewport } = setup()
    const tracker = trackStickToBottom(element as unknown as HTMLElement)
    resizeViewport(300)
    scrollBy(1200)
    resizeViewport(600)
    expect(element.scrollTop).toBe(1000)
    element.scrollHeight = 1700
    tracker.pin()
    expect(element.scrollTop).toBe(1000)
  })

  it("keeps a pinned reader at the bottom when the keyboard opens and when new content arrives", () => {
    const { element, resizeViewport } = setup()
    const tracker = trackStickToBottom(element as unknown as HTMLElement)
    resizeViewport(300)
    expect(element.scrollTop).toBe(1300)
    element.scrollHeight = 1800
    tracker.pin()
    expect(element.scrollTop).toBe(1500)
  })

  it("lets a reader scroll up while new content streams in", () => {
    const { element, scrollBy } = setup()
    const tracker = trackStickToBottom(element as unknown as HTMLElement)
    element.scrollHeight = 1700
    scrollBy(900)
    element.scrollHeight = 1800
    element.scrollTo.mockClear()
    tracker.pin()
    expect(element.scrollTo).not.toHaveBeenCalled()
    expect(element.scrollTop).toBe(900)
  })

  it("keeps the reader anchored when the observer fires before the scroll event", () => {
    const { element, observers, scrollBy } = setup()
    trackStickToBottom(element as unknown as HTMLElement)
    scrollBy(700)
    element.clientHeight = 300
    observers.forEach((observer) => {
      observer.callback()
    })
    scrollBy(700)
    expect(element.scrollTop).toBe(700)
  })

  it("stops listening once disposed", () => {
    const { element, observers, listeners } = setup()
    trackStickToBottom(element as unknown as HTMLElement).dispose()
    expect(observers[0]?.disconnected).toBe(true)
    expect(listeners.size).toBe(0)
  })
})
