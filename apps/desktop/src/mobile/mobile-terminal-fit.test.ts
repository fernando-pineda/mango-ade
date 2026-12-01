import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createMobileFitScheduler } from "./mobile-terminal-fit"

describe("createMobileFitScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("debounces resize bursts to a single fit once layout settles", () => {
    const fitted: { width: number; height: number }[] = []
    const scheduler = createMobileFitScheduler({
      applyFit: (box) => {
        fitted.push(box)
      },
    })

    scheduler.fitImmediate({ width: 390, height: 700 })
    expect(fitted).toEqual([{ width: 390, height: 700 }])

    scheduler.schedule({ width: 390, height: 650 })
    vi.advanceTimersByTime(60)
    scheduler.schedule({ width: 390, height: 590 })
    vi.advanceTimersByTime(60)
    scheduler.schedule({ width: 390, height: 500 })
    vi.advanceTimersByTime(179)
    expect(fitted).toHaveLength(1)

    vi.advanceTimersByTime(1)
    expect(fitted).toEqual([
      { width: 390, height: 700 },
      { width: 390, height: 500 },
    ])
    scheduler.dispose()
  })

  it("ignores sub-pixel jitter and transient height collapses", () => {
    const fitted: { width: number; height: number }[] = []
    const scheduler = createMobileFitScheduler({
      applyFit: (box) => {
        fitted.push(box)
      },
    })

    scheduler.fitImmediate({ width: 390, height: 700 })
    scheduler.schedule({ width: 390.4, height: 699.6 })
    scheduler.schedule({ width: 390, height: 40 })
    vi.advanceTimersByTime(500)
    expect(fitted).toEqual([{ width: 390, height: 700 }])
    scheduler.dispose()
  })

  it("skips resizes while covered by overlays/dialogs and avoids redundant fit if size restores", () => {
    const fitted: { width: number; height: number }[] = []
    const scheduler = createMobileFitScheduler({
      applyFit: (box) => {
        fitted.push(box)
      },
    })

    scheduler.fitImmediate({ width: 390, height: 700 })
    scheduler.setPaused(true)
    scheduler.schedule({ width: 390, height: 350 })
    vi.advanceTimersByTime(500)
    expect(fitted).toEqual([{ width: 390, height: 700 }])

    scheduler.schedule({ width: 390, height: 700 })
    scheduler.setPaused(false)
    vi.advanceTimersByTime(500)
    expect(fitted).toEqual([{ width: 390, height: 700 }])

    scheduler.setPaused(true)
    scheduler.schedule({ width: 844, height: 320 })
    scheduler.setPaused(false)
    vi.advanceTimersByTime(180)
    expect(fitted).toEqual([
      { width: 390, height: 700 },
      { width: 844, height: 320 },
    ])
    scheduler.dispose()
  })
})