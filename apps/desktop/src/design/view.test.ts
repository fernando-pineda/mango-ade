import { describe, expect, it } from "vitest"

import { sampleJourney } from "./fixture"
import { buildView, connectorPath, framesIn, variantFor } from "./view"

describe("journey view", () => {
  it("adds a branch's nodes, edges and region only while it is expanded", () => {
    const journey = sampleJourney()
    const closed = buildView(journey, new Set())
    expect(closed.nodes.map((node) => node.id)).toEqual(["welcome", "method", "email"])
    expect(closed.regions).toEqual([])
    const open = buildView(journey, new Set(["auth"]))
    expect(open.nodes.map((node) => node.id)).toContain("error")
    expect(open.edges).toHaveLength(3)
    expect(closed.height).toBe(56 + 56 + 487 + 52)
    expect(closed.width).toBe(56 + 624 + 200)
    expect(open.height).toBe(56 + 723 + 487 + 52)
    expect(open.regions[0]?.rect).toEqual({ x: 84 - 28, y: 723 - 64, width: 200 + 56, height: 487 + 64 + 28 })
    expect(open.regions[0]?.screens).toBe(1)
  })

  it("rounds connector corners and keeps straight runs straight", () => {
    expect(connectorPath([[0, 0], [100, 0]])).toBe("M 0 0 L 100 0")
    expect(connectorPath([[0, 0], [0, 100], [100, 100]])).toBe("M 0 0 L 0 84 Q 0 100 16 100 L 100 100")
  })

  it("falls back to the other theme and marks the missing capture", () => {
    const screen = (key: string) => {
      const found = sampleJourney().screens[key]
      if (found === undefined) throw new Error(key)
      return found
    }
    expect(variantFor(screen("welcome"), "dark")).toMatchObject({ theme: "dark", missing: false })
    expect(variantFor(screen("email"), "dark")).toMatchObject({ theme: "light", missing: true, variant: { assetId: "b1" } })
  })

  it("hit-tests screen frames inside a marquee and ignores decisions", () => {
    const view = buildView(sampleJourney(), new Set())
    expect(framesIn(view.nodes, { x: 0, y: 0, width: 700, height: 300 })).toEqual(["welcome", "email"])
    expect(framesIn(view.nodes, { x: 300, y: 250, width: 100, height: 50 })).toEqual([])
  })
})
