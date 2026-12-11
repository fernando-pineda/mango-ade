import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { followTranscript, nextStick, registerStickTracker, STICK_DISTANCE_PX, trackStickToBottom } from "./stick-to-bottom"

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

  it("keeps a pinned reader pinned on downward frames that are still far from the bottom", () => {
    const grown = { top: 1000, height: 600, scrollHeight: 2400 }
    expect(nextStick(true, grown, { ...grown, top: 1200 })).toBe(true)
    expect(nextStick(false, grown, { ...grown, top: 1200 })).toBe(false)
  })

  it("treats a bounce back from the bottom overscroll as still at the bottom", () => {
    expect(nextStick(true, { ...settled, top: 1040 }, settled)).toBe(true)
  })
})

type Callback = () => void
type Listener = (event?: unknown) => void
type ScrollToOptions = { top: number; behavior: "smooth" | "instant" }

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
  const listeners = new Map<string, Listener>()
  const scrolls: ScrollToOptions[] = []
  const content = {}
  const element = {
    scrollTop: 0,
    clientHeight: 600,
    scrollHeight: 1600,
    firstElementChild: content,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    scrollTo: vi.fn((options: ScrollToOptions) => {
      scrolls.push(options)
      if (options.behavior === "instant") element.scrollTop = Math.min(options.top, element.scrollHeight - element.clientHeight)
    }),
  }
  const emit = (type: string, event?: unknown) => listeners.get(type)?.(event)
  const scrollBy = (top: number) => {
    element.scrollTop = top
    emit("scroll")
  }
  const resizeViewport = (height: number) => {
    element.clientHeight = height
    element.scrollTop = Math.min(element.scrollTop, element.scrollHeight - element.clientHeight)
    emit("scroll")
    observers[0]?.callback()
  }
  const growContent = (scrollHeight: number) => {
    element.scrollHeight = scrollHeight
    observers[1]?.callback()
  }
  const lastScroll = () => scrolls.at(-1)
  return { element, observers, listeners, scrolls, lastScroll, emit, scrollBy, resizeViewport, growContent }
}

function stubFrames() {
  const queue = new Map<number, () => void>()
  let next = 1
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    queue.set(next, callback)
    return next++
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue.delete(id)
  })
  return () => {
    for (let round = 0; round < 3; round++) {
      const pending = [...queue.values()]
      queue.clear()
      pending.forEach((callback) => {
        callback()
      })
    }
  }
}

function reducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query.includes("prefers-reduced-motion") }))
}

describe("trackStickToBottom", () => {
  let settle = () => {}
  const track = (element: ReturnType<typeof setup>["element"]) => {
    const tracker = trackStickToBottom(element as unknown as HTMLElement)
    settle()
    return tracker
  }

  beforeEach(() => {
    vi.unstubAllGlobals()
    reducedMotion(false)
    settle = stubFrames()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("starts pinned to the bottom without animating and observes the viewport and its content", () => {
    const { element, observers, lastScroll } = setup()
    track(element)
    expect(element.scrollTop).toBe(1000)
    expect(lastScroll()?.behavior).toBe("instant")
    expect(observers[0]?.targets).toEqual([element])
    expect(observers[1]?.targets).toEqual([element.firstElementChild])
  })

  it("jumps instead of gliding while the rows are still being measured after mount and glides once quiet", () => {
    const { element, growContent, lastScroll } = setup()
    trackStickToBottom(element as unknown as HTMLElement)
    growContent(1650)
    expect(lastScroll()).toEqual({ top: 1650, behavior: "instant" })
    growContent(1700)
    expect(lastScroll()).toEqual({ top: 1700, behavior: "instant" })
    settle()
    growContent(1760)
    expect(lastScroll()).toEqual({ top: 1760, behavior: "smooth" })
  })

  it("glides on follow even right after mount", () => {
    const { element, lastScroll } = setup()
    const tracker = trackStickToBottom(element as unknown as HTMLElement)
    element.scrollHeight = 1700
    tracker.follow()
    expect(lastScroll()).toEqual({ top: 1700, behavior: "smooth" })
  })

  it("keeps a reader who scrolled up anchored when the keyboard opens and closes", () => {
    const { element, scrollBy, resizeViewport } = setup()
    const tracker = track(element)
    resizeViewport(300)
    scrollBy(1200)
    resizeViewport(600)
    expect(element.scrollTop).toBe(1000)
    element.scrollHeight = 1700
    tracker.pin()
    expect(element.scrollTop).toBe(1000)
  })

  it("keeps a pinned reader at the bottom instantly while the composer grows with typing", () => {
    const { element, resizeViewport, lastScroll } = setup()
    track(element)
    resizeViewport(540)
    expect(element.scrollTop).toBe(1060)
    expect(lastScroll()?.behavior).toBe("instant")
    resizeViewport(300)
    expect(element.scrollTop).toBe(1300)
    resizeViewport(600)
    expect(element.scrollTop).toBe(1000)
  })

  it("does not yank a reader who scrolled up while the composer grows and shrinks with typing", () => {
    const { element, scrollBy, resizeViewport, scrolls } = setup()
    track(element)
    scrollBy(400)
    scrolls.length = 0
    resizeViewport(540)
    resizeViewport(420)
    resizeViewport(600)
    expect(element.scrollTop).toBe(400)
    expect(scrolls).toEqual([])
  })

  it("lets a reader scroll up while new content streams in", () => {
    const { element, scrollBy, scrolls } = setup()
    const tracker = track(element)
    element.scrollHeight = 1700
    scrollBy(900)
    element.scrollHeight = 1800
    scrolls.length = 0
    tracker.pin()
    expect(scrolls).toEqual([])
    expect(element.scrollTop).toBe(900)
  })

  it("keeps the reader anchored when the observer fires before the scroll event", () => {
    const { element, observers, scrollBy } = setup()
    track(element)
    scrollBy(700)
    element.clientHeight = 300
    observers[0]?.callback()
    scrollBy(700)
    expect(element.scrollTop).toBe(700)
  })

  it("glides to the bottom when new content arrives within one screen", () => {
    const { element, lastScroll } = setup()
    const tracker = track(element)
    element.scrollHeight = 1800
    tracker.pin()
    expect(lastScroll()).toEqual({ top: 1800, behavior: "smooth" })
  })

  it("jumps instead of gliding when the content grows by more than a screen", () => {
    const { element, lastScroll, growContent } = setup()
    track(element)
    growContent(3000)
    expect(lastScroll()).toEqual({ top: 3000, behavior: "instant" })
    expect(element.scrollTop).toBe(2400)
  })

  it("jumps instead of gliding when the user prefers reduced motion", () => {
    reducedMotion(true)
    const { element, lastScroll, growContent } = setup()
    const tracker = track(element)
    growContent(1700)
    expect(lastScroll()?.behavior).toBe("instant")
    element.scrollHeight = 1750
    tracker.follow()
    expect(lastScroll()?.behavior).toBe("instant")
    expect(element.scrollTop).toBe(1150)
  })

  it("stays pinned while smooth scroll frames are still far from the bottom", () => {
    const { element, scrollBy, growContent, lastScroll, scrolls } = setup()
    const tracker = track(element)
    growContent(1900)
    expect(lastScroll()).toEqual({ top: 1900, behavior: "smooth" })
    scrollBy(1050)
    scrollBy(1120)
    scrollBy(1200)
    scrolls.length = 0
    element.scrollHeight = 2000
    tracker.pin()
    expect(lastScroll()).toEqual({ top: 2000, behavior: "smooth" })
  })

  it("follows the bottom on every measurement of the virtualized rows while pinned", () => {
    const { element, growContent, lastScroll } = setup()
    track(element)
    growContent(1650)
    expect(lastScroll()).toEqual({ top: 1650, behavior: "smooth" })
    growContent(1720)
    expect(lastScroll()).toEqual({ top: 1720, behavior: "smooth" })
  })

  it("does not jump a reader who scrolled up when virtualized rows are measured", () => {
    const { element, scrollBy, growContent, scrolls } = setup()
    track(element)
    scrollBy(500)
    scrolls.length = 0
    growContent(1750)
    growContent(1900)
    expect(scrolls).toEqual([])
    expect(element.scrollTop).toBe(500)
  })

  it("re-engages the bottom and glides when following after the reader scrolled up", () => {
    const { element, scrollBy, scrolls, lastScroll, growContent } = setup()
    const tracker = track(element)
    scrollBy(300)
    scrolls.length = 0
    tracker.follow()
    expect(lastScroll()).toEqual({ top: 1600, behavior: "smooth" })
    scrollBy(500)
    scrollBy(900)
    growContent(1700)
    expect(lastScroll()).toEqual({ top: 1700, behavior: "smooth" })
  })

  it("stops a glide when the reader wheels up and then lets them leave the bottom", () => {
    const { element, emit, scrollBy, scrolls, lastScroll, growContent } = setup()
    const tracker = track(element)
    growContent(1900)
    scrollBy(1100)
    emit("wheel", { deltaY: -40 })
    expect(lastScroll()).toEqual({ top: 1100, behavior: "instant" })
    scrollBy(1060)
    scrolls.length = 0
    element.scrollHeight = 2000
    tracker.pin()
    growContent(2100)
    expect(scrolls).toEqual([])
    expect(element.scrollTop).toBe(1060)
  })

  it("ignores wheel down, and wheel up when nothing is gliding", () => {
    const { element, emit, growContent, scrolls } = setup()
    track(element)
    scrolls.length = 0
    emit("wheel", { deltaY: -40 })
    growContent(1900)
    emit("wheel", { deltaY: 40 })
    expect(scrolls).toEqual([{ top: 1900, behavior: "smooth" }])
  })

  it("stops a glide on touch, pointer down and page-up keys but not on other keys", () => {
    for (const [type, event, cancels] of [
      ["touchstart", undefined, true],
      ["pointerdown", undefined, true],
      ["keydown", { key: "PageUp" }, true],
      ["keydown", { key: "ArrowUp" }, true],
      ["keydown", { key: "Home" }, true],
      ["keydown", { key: "ArrowDown" }, false],
    ] as const) {
      const { element, emit, growContent, scrollBy, lastScroll } = setup()
      track(element)
      growContent(1900)
      scrollBy(1200)
      emit(type, event)
      expect(lastScroll()?.behavior).toBe(cancels ? "instant" : "smooth")
    }
  })

  it("settles the glide on scrollend so a later wheel up does not interrupt anything", () => {
    const { element, emit, growContent, scrollBy, scrolls } = setup()
    track(element)
    growContent(1900)
    scrollBy(1300)
    emit("scrollend")
    scrolls.length = 0
    emit("wheel", { deltaY: -40 })
    expect(scrolls).toEqual([])
  })

  it("settles the glide when it lands within a pixel of the bottom", () => {
    const { element, emit, growContent, scrollBy, scrolls } = setup()
    track(element)
    growContent(1900)
    scrollBy(1299.6)
    scrolls.length = 0
    emit("wheel", { deltaY: -40 })
    expect(scrolls).toEqual([])
  })

  it("keeps gliding when the composer resizes mid-glide", () => {
    const { element, growContent, resizeViewport, lastScroll } = setup()
    track(element)
    growContent(1900)
    resizeViewport(540)
    expect(lastScroll()?.behavior).toBe("smooth")
  })

  it("stops listening once disposed", () => {
    const { element, observers, listeners } = setup()
    trackStickToBottom(element as unknown as HTMLElement).dispose()
    expect(observers.every((observer) => observer.disconnected)).toBe(true)
    expect(listeners.size).toBe(0)
  })
})

describe("followTranscript", () => {
  it("follows the registered transcript of that agent only until it unregisters", () => {
    const follow = vi.fn()
    const other = vi.fn()
    const unregister = registerStickTracker("host:1", { pin: vi.fn(), follow, dispose: vi.fn() })
    registerStickTracker("host:2", { pin: vi.fn(), follow: other, dispose: vi.fn() })
    followTranscript("host:1")
    expect(follow).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
    unregister()
    followTranscript("host:1")
    expect(follow).toHaveBeenCalledOnce()
  })

  it("keeps a newer tracker registered when an older one unregisters late", () => {
    const first = vi.fn()
    const second = vi.fn()
    const unregisterFirst = registerStickTracker("host:3", { pin: vi.fn(), follow: first, dispose: vi.fn() })
    registerStickTracker("host:3", { pin: vi.fn(), follow: second, dispose: vi.fn() })
    unregisterFirst()
    followTranscript("host:3")
    expect(second).toHaveBeenCalledOnce()
  })
})
