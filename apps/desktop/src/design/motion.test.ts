import { describe, expect, it } from "vitest"

import { compileMotion } from "./motion-ai"
import { frameAt, motionPatch, pathFrameAt, presetMotion } from "./motion-spec"
import { dampingFor, easingCss, easingCurve, springAt, springLinear } from "./spring"

describe("spring easing", () => {
  it("maps overshoot to a damping ratio whose peak matches", () => {
    expect(dampingFor("spring", 0)).toBe(1)
    const zeta = dampingFor("bouncy", 50)
    const peak = Math.max(...Array.from({ length: 400 }, (_, at) => springAt(zeta, at / 400)))
    expect(peak).toBeCloseTo(1 + 0.04 + 0.28, 2)
    expect(dampingFor("bouncy", 90)).toBeLessThan(dampingFor("bouncy", 20))
  })

  it("samples into CSS linear() ending at 1 and falls back to an overshoot cubic-bezier", () => {
    const css = springLinear(dampingFor("spring", 40))
    expect(css.startsWith("linear(0, ")).toBe(true)
    expect(css.endsWith(", 1)")).toBe(true)
    expect(easingCss({ easing: "bouncy", overshoot: 60 }, false)).toMatch(/^cubic-bezier\(0\.34, 1\.\d+, 0\.64, 1\)$/)
    expect(easingCss({ easing: "ease_in_out", overshoot: 0 })).toBe("cubic-bezier(0.42, 0, 0.58, 1)")
    expect(easingCss({ easing: "custom_bezier", overshoot: 0, cubicBezier: [0.1, 0.9, 0.2, 1] })).toBe("cubic-bezier(0.1, 0.9, 0.2, 1)")
  })

  it("draws a curve preview that overshoots for bouncy and not for ease", () => {
    expect(Math.max(...easingCurve({ easing: "bouncy", overshoot: 70 }).map((point) => point.y))).toBeGreaterThan(1.2)
    expect(Math.max(...easingCurve({ easing: "ease", overshoot: 0 }).map((point) => point.y))).toBeLessThanOrEqual(1.0001)
  })
})

describe("motion keyframes", () => {
  it("builds transform, opacity, blur and stroke frames from a spec", () => {
    const spec = { ...presetMotion("pop_bouncy", { kind: "rect" }), blur: [6, 0] as [number, number] }
    expect(frameAt(spec, 0)).toEqual({ transform: "translate(0px, 0px) scale(0.6) rotate(0deg)", opacity: 0, filter: "blur(6px)" })
    expect(frameAt(spec, 1)).toMatchObject({ opacity: 1, filter: "blur(0px)" })
    expect(pathFrameAt(presetMotion("svg_draw", { kind: "vector" }), 0)).toEqual({ strokeDashoffset: "1" })
    expect(presetMotion("svg_draw", { kind: "rect" }).svgDraw).toBeNull()
  })
})

describe("natural-language motion compiler", () => {
  it("compiles an English prompt with duration, direction, scale and spring", () => {
    const { spec, notes } = compileMotion("Slide up 40px and pop in with a bouncy spring over 1.2s after 200ms", { kind: "rect" })
    expect(spec.translateY).toEqual([40, 0])
    expect(spec.scale).toEqual([0.6, 1])
    expect(spec.easing).toBe("bouncy")
    expect(spec.durationMs).toBe(1200)
    expect(spec.delayMs).toBe(200)
    expect(notes.at(-1)).toBe("1200 ms, bouncy")
  })

  it("compiles Spanish prompts for loops, rotation, hover and fades", () => {
    const spin = compileMotion("que gire en bucle infinito lento", { kind: "ellipse" })
    expect(spin.spec.rotate).toEqual([0, 360])
    expect(spin.spec.iterations).toBe(0)
    expect(spin.spec.trigger).toBe("loop")
    expect(spin.spec.durationMs).toBe(3200)
    const hover = compileMotion("aparece suave desde la izquierda al pasar el mouse en 800 ms", { kind: "rect" })
    expect(hover.spec.opacity).toEqual([0, 1])
    expect(hover.spec.translateX).toEqual([-32, 0])
    expect(hover.spec.trigger).toBe("hover")
    expect(hover.spec.durationMs).toBe(800)
    expect(hover.spec.easing).toBe("ease_in_out")
  })

  it("draws vector strokes only on vector layers and defaults to a fade", () => {
    expect(compileMotion("draw the logo stroke", { kind: "vector" }).spec.svgDraw).toEqual([0, 1])
    const skipped = compileMotion("dibuja el trazo", { kind: "rect" })
    expect(skipped.spec.svgDraw ?? null).toBeNull()
    expect(skipped.notes[0]).toMatch(/needs a vector/)
    expect(compileMotion("hello", { kind: "rect" }).spec.preset).toBe("fade_in")
  })

  it("respects shimmer, float, pulse and repeat counts", () => {
    expect(compileMotion("glass shimmer", { kind: "rect" }).spec.preset).toBe("glass_shimmer")
    expect(compileMotion("flota suavemente", { kind: "rect" }).spec.preset).toBe("float")
    expect(compileMotion("pulse 3 times", { kind: "rect" }).spec.iterations).toBe(3)
  })
})

describe("motion updates", () => {
  it("clears properties the next spec does not animate", () => {
    const merged: Record<string, unknown> = { ...presetMotion("pop_bouncy", { kind: "rect" }), ...motionPatch(presetMotion("fade_in", { kind: "rect" })) }
    const stored = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null))
    expect(stored).not.toHaveProperty("scale")
    expect(stored).toHaveProperty("opacity", [0, 1])
  })

  it("keeps the layer's own opacity and blur under the animation", () => {
    const spec = { ...presetMotion("fade_in", { kind: "rect" }), blur: [8, 0] as [number, number] }
    expect(frameAt(spec, 1, { opacity: 0.5, blur: 2 })).toMatchObject({ opacity: 0.5, filter: "blur(2px)" })
  })

  it("clamps long prompts without splitting characters", () => {
    const { spec } = compileMotion("😀".repeat(80) + " fade in", { kind: "rect" })
    expect(Array.from(spec.name)).toHaveLength(64)
    expect(spec.name).toBe("😀".repeat(64))
  })
})
