import { describe, expect, it } from "vitest"

import {
  attachMobileDrawerGesture,
  clampDrawerOffset,
  type DrawerGestureTarget,
  type DrawerTouchPoint,
} from "./mobile-drawer-gesture"

type Listener = (event: FakeTouchEvent) => void

type FakeTouchEvent = {
  touches: readonly DrawerTouchPoint[]
  changedTouches: readonly DrawerTouchPoint[]
  defaultPrevented: boolean
  preventDefault: () => void
}

function makeTouchEvent(touches: DrawerTouchPoint[], changedTouches: DrawerTouchPoint[] = touches): FakeTouchEvent {
  const event: FakeTouchEvent = {
    touches,
    changedTouches,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true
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

describe("clampDrawerOffset", () => {
  it("clamps positive overscroll to 0 and leftward overscroll to -width", () => {
    expect(clampDrawerOffset(0, 312)).toBe(0)
    expect(clampDrawerOffset(40, 312)).toBe(0)
    expect(clampDrawerOffset(-50, 312)).toBe(-50)
    expect(clampDrawerOffset(-312, 312)).toBe(-312)
    expect(clampDrawerOffset(-420, 312)).toBe(-312)
    expect(clampDrawerOffset(12, 0)).toBe(0)
  })
})

describe("attachMobileDrawerGesture", () => {
  function createHarness(width = 312) {
    const panel = new FakeEventTarget()
    const changes: { offset: number; dragging: boolean }[] = []
    let closed = 0
    let now = 1_000

    const target: DrawerGestureTarget = {
      getWidth: () => width,
      onOffsetChange: (offset, dragging) => {
        changes.push({ offset, dragging })
      },
      onClose: () => {
        closed += 1
      },
      now: () => now,
    }

    const detach = attachMobileDrawerGesture(panel as unknown as HTMLElement, target)
    return {
      panel,
      changes,
      get closed() {
        return closed
      },
      advance(ms: number) {
        now += ms
      },
      detach,
    }
  }

  it("ignores movements within touch slop before locking axis", () => {
    const h = createHarness()
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 200, clientY: 200 }]))
    const move = makeTouchEvent([{ identifier: 1, clientX: 193, clientY: 201 }])
    h.panel.emit("touchmove", move)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 193, clientY: 201 }]))
    expect(move.defaultPrevented).toBe(false)
    expect(h.changes).toEqual([])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("locks vertical on vertical or diagonal scroll so drawer never shifts or closes", () => {
    const h = createHarness()
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 200, clientY: 200 }]))
    h.advance(16)
    const diagonalScroll = makeTouchEvent([{ identifier: 1, clientX: 185, clientY: 160 }])
    h.panel.emit("touchmove", diagonalScroll)
    h.advance(16)
    const followUpLeftDrift = makeTouchEvent([{ identifier: 1, clientX: 80, clientY: 155 }])
    h.panel.emit("touchmove", followUpLeftDrift)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 80, clientY: 155 }]))
    expect(diagonalScroll.defaultPrevented).toBe(false)
    expect(followUpLeftDrift.defaultPrevented).toBe(false)
    expect(h.changes).toEqual([])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("never overscrolls rightward when dragged right from open", () => {
    const h = createHarness()
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 100, clientY: 200 }]))
    h.advance(16)
    const rightMove = makeTouchEvent([{ identifier: 1, clientX: 140, clientY: 200 }])
    h.panel.emit("touchmove", rightMove)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 140, clientY: 200 }]))
    expect(rightMove.defaultPrevented).toBe(false)
    expect(h.changes).toEqual([])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("clamps rightward drift to 0 even after locking horizontal leftward", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 220, clientY: 200 }]))
    h.advance(100)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 180, clientY: 202 }]))
    h.advance(100)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 260, clientY: 202 }]))
    h.advance(100)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: -200, clientY: 202 }]))
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: -200, clientY: 202 }]))
    expect(h.changes).toEqual([
      { offset: -40, dragging: true },
      { offset: 0, dragging: true },
      { offset: -312, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(1)
    h.detach()
  })

  it("locks horizontal on deliberate leftward drag and closes past offset threshold", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 240, clientY: 200 }]))
    h.advance(250)
    const move = makeTouchEvent([{ identifier: 1, clientX: 150, clientY: 205 }])
    h.panel.emit("touchmove", move)
    h.advance(16)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 150, clientY: 205 }]))
    expect(move.defaultPrevented).toBe(true)
    expect(h.changes).toEqual([
      { offset: -90, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(1)
    h.detach()
  })

  it("closes on fast leftward flick even with offset above -72", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 240, clientY: 200 }]))
    h.advance(16)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 205, clientY: 201 }]))
    h.advance(16)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 205, clientY: 201 }]))
    expect(h.changes).toEqual([
      { offset: -35, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(1)
    h.detach()
  })

  it("snaps short slow leftward drag back to 0 without closing", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 200, clientY: 200 }]))
    h.advance(200)
    const move = makeTouchEvent([{ identifier: 1, clientX: 170, clientY: 202 }])
    h.panel.emit("touchmove", move)
    h.advance(16)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 170, clientY: 202 }]))
    expect(move.defaultPrevented).toBe(true)
    expect(h.changes).toEqual([
      { offset: -30, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("ignores stale release velocity after a pause on a short drag", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 240, clientY: 200 }]))
    h.advance(16)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 205, clientY: 201 }]))
    h.advance(120)
    h.panel.emit("touchend", makeTouchEvent([], [{ identifier: 1, clientX: 205, clientY: 201 }]))
    expect(h.changes).toEqual([
      { offset: -35, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("cancels active horizontal drag when a second touch begins", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 240, clientY: 200 }]))
    h.advance(100)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 150, clientY: 200 }]))
    h.panel.emit(
      "touchstart",
      makeTouchEvent([
        { identifier: 1, clientX: 150, clientY: 200 },
        { identifier: 2, clientX: 200, clientY: 220 },
      ]),
    )
    expect(h.changes).toEqual([
      { offset: -90, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(0)
    h.detach()
  })

  it("resets offset to 0 on touchcancel without closing", () => {
    const h = createHarness(312)
    h.panel.emit("touchstart", makeTouchEvent([{ identifier: 1, clientX: 240, clientY: 200 }]))
    h.advance(16)
    h.panel.emit("touchmove", makeTouchEvent([{ identifier: 1, clientX: 140, clientY: 202 }]))
    h.panel.emit("touchcancel", makeTouchEvent([], [{ identifier: 1, clientX: 140, clientY: 202 }]))
    expect(h.changes).toEqual([
      { offset: -100, dragging: true },
      { offset: 0, dragging: false },
    ])
    expect(h.closed).toBe(0)
    h.detach()
  })
})