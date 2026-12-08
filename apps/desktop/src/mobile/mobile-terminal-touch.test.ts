import { afterEach, describe, expect, it, vi } from "vitest"

import {
  attachMobileTerminalTouch,
  cellFromClientPoint,
  encodeAlternateScroll,
  encodeMouseTap,
  encodeMouseWheel,
  type TouchPoint,
  type TouchTarget,
} from "./mobile-terminal-touch"

type Listener = (event: FakeTouchEvent) => void

type FakeTouchEvent = {
  touches: readonly TouchPoint[]
  changedTouches: readonly TouchPoint[]
  defaultPrevented: boolean
  propagationStopped: boolean
  preventDefault: () => void
  stopPropagation: () => void
}

function makeTouchEvent(touches: TouchPoint[], changedTouches: TouchPoint[] = touches): FakeTouchEvent {
  const event: FakeTouchEvent = {
    touches,
    changedTouches,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      event.defaultPrevented = true
    },
    stopPropagation() {
      event.propagationStopped = true
    },
  }
  return event
}

class FakeEventTarget {
  private listeners = new Map<string, Set<Listener>>()

  addEventListener(type: string, listener: Listener) {
    let bucket = this.listeners.get(type)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(type, bucket)
    }
    bucket.add(listener)
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string, event: FakeTouchEvent) {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }
}

const decoder = new TextDecoder()

describe("terminal cell coordinate and mouse encoding", () => {
  it("maps client coordinates to clamped 1-based terminal cell coordinates", () => {
    const rect = { left: 10, top: 20, width: 320, height: 400 }
    expect(cellFromClientPoint(10, 20, rect, 40, 25, { width: 8, height: 16 })).toEqual({ col: 1, row: 1 })
    expect(cellFromClientPoint(10 + 8 * 5 + 3, 20 + 16 * 3 + 7, rect, 40, 25, { width: 8, height: 16 })).toEqual({
      col: 6,
      row: 4,
    })
    expect(cellFromClientPoint(-50, -50, rect, 40, 25, { width: 8, height: 16 })).toEqual({ col: 1, row: 1 })
    expect(cellFromClientPoint(999, 999, rect, 40, 25, { width: 8, height: 16 })).toEqual({ col: 40, row: 25 })
  })

  it("encodes SGR press+release and X10 fallback for mouse taps", () => {
    expect(encodeMouseTap(12, 7, "none", "SGR")).toEqual([])
    expect(encodeMouseTap(12, 7, "vt200", "SGR").map((bytes) => decoder.decode(bytes))).toEqual([
      "\x1b[<0;12;7M",
      "\x1b[<0;12;7m",
    ])
    expect(encodeMouseTap(12, 7, "x10", "SGR").map((bytes) => decoder.decode(bytes))).toEqual(["\x1b[<0;12;7M"])
    expect(encodeMouseTap(5, 3, "vt200", "DEFAULT").map((bytes) => [...bytes])).toEqual([
      [0x1b, 0x5b, 0x4d, 32, 37, 35],
      [0x1b, 0x5b, 0x4d, 35, 37, 35],
    ])
    expect(encodeMouseTap(5, 3, "x10", "DEFAULT").map((bytes) => [...bytes])).toEqual([
      [0x1b, 0x5b, 0x4d, 32, 37, 35],
    ])
  })

  it("encodes mouse wheel and alternate-screen arrow scroll sequences", () => {
    expect(decoder.decode(encodeMouseWheel("up", 8, 4, "SGR"))).toBe("\x1b[<64;8;4M")
    expect(decoder.decode(encodeMouseWheel("down", 8, 4, "SGR"))).toBe("\x1b[<65;8;4M")
    expect([...encodeMouseWheel("up", 5, 3, "DEFAULT")]).toEqual([0x1b, 0x5b, 0x4d, 96, 37, 35])
    expect([...encodeMouseWheel("down", 5, 3, "DEFAULT")]).toEqual([0x1b, 0x5b, 0x4d, 97, 37, 35])
    expect(decoder.decode(encodeAlternateScroll("up", 2, false))).toBe("\x1b[A\x1b[A")
    expect(decoder.decode(encodeAlternateScroll("down", 3, false))).toBe("\x1b[B\x1b[B\x1b[B")
    expect(decoder.decode(encodeAlternateScroll("up", 1, true))).toBe("\x1bOA")
    expect(decoder.decode(encodeAlternateScroll("down", 1, true))).toBe("\x1bOB")
  })
})

describe("attachMobileTerminalTouch", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function createHarness(overrides: Partial<TouchTarget> = {}) {
    const surface = new FakeEventTarget()
    const scrolled: number[] = []
    const sent: Uint8Array[] = []
    let focused = 0
    const openedLinks: { col: number; row: number; urlsOnly?: boolean }[] = []
    let now = 1_000
    const frames: ((time: number) => void)[] = []

    const target: TouchTarget = {
      getRect: () => ({ left: 0, top: 0, width: 320, height: 400 }),
      getCellSize: () => ({ width: 8, height: 20 }),
      getGridSize: () => ({ cols: 40, rows: 20 }),
      getBufferState: () => ({ type: "normal", viewportY: 40, baseY: 80 }),
      getMouseMode: () => "none",
      getMouseEncoding: () => "SGR",
      isApplicationCursorKeys: () => false,
      scrollLines: (lines) => {
        scrolled.push(lines)
      },
      sendInput: (bytes) => {
        sent.push(bytes)
      },
      openLinkAt: (col, row, urlsOnly) => {
        openedLinks.push(urlsOnly ? { col, row, urlsOnly } : { col, row })
        return false
      },
      focus: () => {
        focused += 1
      },
      now: () => now,
      requestFrame: (cb) => {
        frames.push(cb)
        return frames.length
      },
      cancelFrame: () => {},
      ...overrides,
    }

    const detach = attachMobileTerminalTouch(surface as unknown as HTMLElement, target)
    return {
      surface,
      scrolled,
      sent,
      openedLinks,
      frames,
      get focused() {
        return focused
      },
      advance(ms: number) {
        now += ms
      },
      detach,
    }
  }

  it("scrolls normal scrollback 1:1 on vertical drag and prevents default page scroll", () => {
    const h = createHarness()
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 120, clientY: 200 }]))
    const move1 = makeTouchEvent([{ identifier: 1, clientX: 120, clientY: 240 }])
    h.surface.emit("touchmove", move1)
    expect(move1.defaultPrevented).toBe(true)
    expect(h.scrolled).toEqual([-2])

    const move2 = makeTouchEvent([{ identifier: 1, clientX: 120, clientY: 180 }])
    h.surface.emit("touchmove", move2)
    expect(h.scrolled).toEqual([-2, 3])
    expect(h.focused).toBe(0)
    h.detach()
  })

  it("applies gentle inertia after a fast normal-buffer flick", () => {
    const h = createHarness()
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 120, clientY: 100 }]))
    h.advance(16)
    h.surface.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 120, clientY: 160 }]))
    h.advance(16)
    h.surface.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 120, clientY: 160 }]))
    expect(h.frames.length).toBeGreaterThan(0)
    const countBefore = h.scrolled.length
    h.frames[0]?.(1_048)
    expect(h.scrolled.length).toBeGreaterThan(countBefore)
    expect(h.scrolled.at(-1)).toBeLessThan(0)
    h.detach()
  })

  it("ignores touches starting inside the left-edge drawer swipe zone", () => {
    const h = createHarness()
    const start = makeTouchEvent([{ identifier: 1, clientX: 16, clientY: 200 }])
    h.surface.emit("touchstart", start)
    const move = makeTouchEvent([{ identifier: 1, clientX: 80, clientY: 260 }])
    h.surface.emit("touchmove", move)
    const end = makeTouchEvent([], [{ identifier: 1, clientX: 80, clientY: 260 }])
    h.surface.emit("touchend", end)
    expect(start.defaultPrevented).toBe(false)
    expect(move.defaultPrevented).toBe(false)
    expect(h.scrolled).toEqual([])
    expect(h.focused).toBe(0)
    h.detach()
  })

  it("sends SGR wheel sequences on vertical drag when mouse tracking is active", () => {
    const h = createHarness({
      getBufferState: () => ({ type: "alternate", viewportY: 0, baseY: 0 }),
      getMouseMode: () => "vt200",
    })
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 84, clientY: 105 }]))
    h.surface.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 84, clientY: 145 }]))
    expect(h.scrolled).toEqual([])
    expect(h.sent.map((bytes) => decoder.decode(bytes))).toEqual(["\x1b[<64;11;8M", "\x1b[<64;11;8M"])
    h.detach()
  })

  it("sends arrow keys on vertical drag in alternate screen without mouse tracking", () => {
    const h = createHarness({
      getBufferState: () => ({ type: "alternate", viewportY: 0, baseY: 0 }),
      getMouseMode: () => "none",
      isApplicationCursorKeys: () => false,
    })
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 100, clientY: 200 }]))
    h.surface.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 100, clientY: 160 }]))
    expect(h.scrolled).toEqual([])
    expect(h.sent.map((bytes) => decoder.decode(bytes))).toEqual(["\x1b[B\x1b[B"])
    h.detach()
  })

  it("sends SGR mouse press and release at exact tapped cell when mouse tracking is active", () => {
    const h = createHarness({ getMouseMode: () => "vt200" })
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 82, clientY: 65 }]))
    h.advance(60)
    const end = makeTouchEvent([], [{ identifier: 1, clientX: 84, clientY: 66 }])
    h.surface.emit("touchend", end)
    expect(end.defaultPrevented).toBe(true)
    expect(h.sent.map((bytes) => decoder.decode(bytes))).toEqual(["\x1b[<0;11;4M", "\x1b[<0;11;4m"])
    expect(h.focused).toBe(0)
    h.detach()
  })

  it("focuses terminal on short normal-mode tap when no link is hit, and skips focus when a link opens", () => {
    const h = createHarness()
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 82, clientY: 65 }]))
    h.advance(50)
    h.surface.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 84, clientY: 66 }]))
    expect(h.openedLinks).toEqual([{ col: 11, row: 4 }])
    expect(h.focused).toBe(1)
    h.detach()

    const linkHit = createHarness({ openLinkAt: () => true })
    linkHit.surface.emit("touchstart", makeTouchEvent([{ identifier: 2, clientX: 82, clientY: 65 }]))
    linkHit.advance(50)
    linkHit.surface.emit("touchend", makeTouchEvent([], [{ identifier: 2, clientX: 83, clientY: 65 }]))
    expect(linkHit.focused).toBe(0)
    linkHit.detach()
  })

  it("opens a URL under a tap instead of sending a mouse click when mouse tracking is active", () => {
    const opened: { col: number; row: number; urlsOnly: boolean | undefined }[] = []
    const h = createHarness({
      getMouseMode: () => "vt200",
      openLinkAt: (col, row, urlsOnly) => {
        opened.push({ col, row, urlsOnly })
        return true
      },
    })
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 82, clientY: 65 }]))
    h.advance(60)
    const end = makeTouchEvent([], [{ identifier: 1, clientX: 84, clientY: 66 }])
    h.surface.emit("touchend", end)
    expect(end.defaultPrevented).toBe(true)
    expect(opened).toEqual([{ col: 11, row: 4, urlsOnly: true }])
    expect(h.sent).toEqual([])
    expect(h.focused).toBe(0)
    h.detach()
  })

  it("asks only for URLs before sending the mouse click when the tap misses a link in mouse mode", () => {
    const h = createHarness({ getMouseMode: () => "vt200" })
    h.surface.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 82, clientY: 65 }]))
    h.advance(60)
    h.surface.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 84, clientY: 66 }]))
    expect(h.openedLinks).toEqual([{ col: 11, row: 4, urlsOnly: true }])
    expect(h.sent.map((bytes) => decoder.decode(bytes))).toEqual(["\x1b[<0;11;4M", "\x1b[<0;11;4m"])
    h.detach()
  })
})
