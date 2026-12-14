import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { frameQueue } from "./frame-queue"

const frames: (() => void)[] = []

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run))
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => undefined
  })
})

afterEach(() => {
  frames.length = 0
  vi.unstubAllGlobals()
})

describe("frame queue", () => {
  it("folds every update of a frame into one apply", () => {
    const applied: number[] = []
    const queue = frameQueue<number>((value) => applied.push(value))
    queue.push((pending) => (pending ?? 0) + 1)
    queue.push((pending) => (pending ?? 0) + 2)
    queue.push((pending) => (pending ?? 0) * 10)
    expect(frames).toHaveLength(1)
    frames[0]?.()
    expect(applied).toEqual([30])
  })

  it("flushes the pending value at once and cancels drop it", () => {
    const applied: string[] = []
    const queue = frameQueue<string>((value) => applied.push(value))
    queue.push(() => "a")
    queue.flush()
    queue.push(() => "b")
    queue.cancel()
    for (const run of frames) run()
    expect(applied).toEqual(["a"])
  })
})
