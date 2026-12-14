import { describe, expect, it } from "vitest"

import { bounds, elastic, fitCam, flight, focusCam, rubberBand, stepSpring, zoomAround } from "./camera"

describe("camera physics", () => {
  it("settles a critically damped spring on its target without overshoot", () => {
    let [x, v] = [100, 0]
    let peak = 0
    for (let step = 0; step < 400; step += 1) {
      ;[x, v] = stepSpring(x, v, 0, 0.02, 16)
      peak = Math.min(peak, x)
    }
    expect(Math.abs(x)).toBeLessThan(0.01)
    expect(peak).toBeGreaterThan(-0.5)
  })

  it("rubber-bands overscroll below the dimension and elastic only applies outside bounds", () => {
    expect(rubberBand(10_000, 800)).toBeLessThan(800)
    expect(rubberBand(100, 800)).toBeLessThan(100)
    expect(elastic(50, 0, 100, 800)).toBe(50)
    expect(elastic(-200, 0, 100, 800)).toBeGreaterThan(-200)
    expect(elastic(-200, 0, 100, 800)).toBeLessThan(0)
  })

  it("fits the whole canvas centred and never zooms past 100%", () => {
    const wide = fitCam({ width: 4000, height: 1000 }, { width: 1024, height: 768 })
    expect(wide.scale).toBeCloseTo(1000 / 4000)
    expect(wide.x).toBeCloseTo((1024 - 4000 * wide.scale) / 2)
    expect(fitCam({ width: 200, height: 100 }, { width: 1024, height: 768 }).scale).toBe(1)
    const focused = focusCam({ x: 100, y: 100, width: 200, height: 200 }, { width: 600, height: 600 })
    expect(focused.x + 200 * focused.scale).toBeCloseTo(300)
  })

  it("keeps the world point under the pointer fixed while zooming", () => {
    const cam = { x: 40, y: -20, scale: 0.8 }
    const next = zoomAround(cam, 2, 300, 200)
    expect((300 - next.x) / next.scale).toBeCloseTo((300 - cam.x) / cam.scale)
    expect((200 - next.y) / next.scale).toBeCloseTo((200 - cam.y) / cam.scale)
  })

  it("flies along a van Wijk geodesic that starts and ends on the cameras", () => {
    const from = { x: 0, y: 0, scale: 1 }
    const to = { x: -2000, y: -400, scale: 0.5 }
    const plan = flight(from, to, { width: 1200, height: 800 })
    const start = plan.at(0)
    expect(start.x).toBeCloseTo(0)
    expect(start.scale).toBeCloseTo(1)
    expect(plan.at(1)).toEqual(to)
    expect(plan.at(0.5).scale).toBeLessThan(0.5)
    expect(plan.duration).toBeGreaterThanOrEqual(240)
    expect(plan.duration).toBeLessThanOrEqual(520)
  })

  it("lets a quarter of the viewport stay over the content at the soft bounds", () => {
    const b = bounds(1, { width: 2000, height: 1000 }, { width: 800, height: 600 })
    expect(b.maxX).toBe(600)
    expect(b.minX).toBe(200 - 2000)
  })
})
