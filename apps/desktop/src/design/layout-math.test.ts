import { describe, expect, it } from "vitest"

import { parseGradient, serializeGradient } from "./gradient"
import { masonry, masonryColumns } from "./masonry"
import { boundVar, colorToken, DEFAULT_TOKENS, tokenStyle } from "./tokens"
import { nodeProblem } from "./validate"

describe("masonry", () => {
  it("places each child in the shortest column, leftmost on ties", () => {
    const layout = masonry(340, [10, 10, 10, 10], 3, 10, 20, [100, 50, 80, 30, 40])
    expect(layout.columnWidth).toBe(100)
    expect(layout.positions).toEqual([
      { x: 10, y: 10 },
      { x: 120, y: 10 },
      { x: 230, y: 10 },
      { x: 120, y: 80 },
      { x: 230, y: 110 },
    ])
    expect(layout.height).toBe(160)
  })

  it("parses the column count with a safe default", () => {
    expect(masonryColumns("4")).toBe(4)
    expect(masonryColumns("repeat(2, 1fr)")).toBe(3)
    expect(masonryColumns(null)).toBe(3)
  })
})

describe("gradients", () => {
  it("round-trips linear and radial gradients through the stop editor model", () => {
    const linear = parseGradient("linear-gradient(135deg, #ff6b00 0%, rgb(124 58 237 / 0.8) 100%)")
    expect(linear).toEqual({ type: "linear", angle: 135, stops: [{ color: "#ff6b00", at: 0 }, { color: "rgb(124 58 237 / 0.8)", at: 100 }] })
    expect(serializeGradient(linear as never)).toBe("linear-gradient(135deg, #ff6b00 0%, rgb(124 58 237 / 0.8) 100%)")
    expect(parseGradient("radial-gradient(circle at 50% 50%, red, blue, var(--ds-color-brand))")?.stops.map((stop) => stop.at)).toEqual([0, 50, 100])
    expect(parseGradient("linear-gradient(to right, red, blue)")?.angle).toBe(90)
    expect(parseGradient("#fff")).toBeNull()
  })
})

describe("tokens", () => {
  it("exposes namespaced CSS variables that do not shadow app theme variables", () => {
    const vars = tokenStyle(DEFAULT_TOKENS) as Record<string, string>
    expect(vars["--ds-color-brand"]).toBe("#ff6b00")
    expect(vars["--ds-space-4"]).toBe("16px")
    expect(vars["--ds-font-title-size"]).toBe("24px")
    expect(Object.keys(vars).every((name) => name.startsWith("--ds-"))).toBe(true)
    expect(boundVar("gap", "4")).toBe("var(--ds-space-4)")
    expect(boundVar("fontSize", "body")).toBe("var(--ds-font-body-size)")
    expect(colorToken("var(--ds-color-ink-muted)")).toBe("ink-muted")
  })
})

describe("node validation mirrors the daemon", () => {
  const rect = { id: "r", parent: null, name: "r", kind: "rect" as const, x: 0, y: 0, width: 10, height: 10, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null }
  it("accepts gradients and rejects unsafe paints and bad bindings", () => {
    expect(nodeProblem({ ...rect, style: { ...rect.style, fill: "linear-gradient(90deg, #fff 0%, #000 100%)" } })).toBeNull()
    expect(nodeProblem({ ...rect, style: { ...rect.style, fill: "linear-gradient(url(x), red)" } })).toMatch(/fills/)
    expect(nodeProblem({ ...rect, bindings: { radius: "Bad Name" } })).toMatch(/bindings/)
    expect(nodeProblem({ ...rect, bindings: { radius: null } })).toBeNull()
  })
})
