import type { DesignNode, MotionPreset, MotionSpec, Pair } from "./types"

export const PRESET_LABELS: Record<MotionPreset, string> = {
  fade_in: "Fade In",
  slide_up: "Slide Up",
  slide_down: "Slide Down",
  pop_bouncy: "Pop Bouncy",
  float: "Float",
  pulse: "Pulse",
  spin: "Spin",
  svg_draw: "SVG Draw",
  glass_shimmer: "Glass Shimmer",
  custom: "Custom",
}

const BASE: MotionSpec = { name: "", preset: "custom", trigger: "mount", durationMs: 600, delayMs: 0, iterations: 1, direction: "normal", easing: "ease_out", overshoot: 0 }

const PRESETS: Record<MotionPreset, Partial<MotionSpec>> = {
  fade_in: { opacity: [0, 1], durationMs: 500 },
  slide_up: { translateY: [24, 0], opacity: [0, 1], durationMs: 600 },
  slide_down: { translateY: [-24, 0], opacity: [0, 1], durationMs: 600 },
  pop_bouncy: { scale: [0.6, 1], opacity: [0, 1], easing: "bouncy", overshoot: 55, durationMs: 700 },
  float: { translateY: [0, -8], trigger: "loop", iterations: 0, direction: "alternate", easing: "ease_in_out", durationMs: 1800 },
  pulse: { scale: [1, 1.06], trigger: "loop", iterations: 0, direction: "alternate", easing: "ease_in_out", durationMs: 900 },
  spin: { rotate: [0, 360], trigger: "loop", iterations: 0, easing: "linear", durationMs: 2000 },
  svg_draw: { svgDraw: [0, 1], easing: "ease_in_out", durationMs: 1400 },
  glass_shimmer: { opacity: [0.82, 1], scale: [1, 1.02], blur: [2, 0], trigger: "loop", iterations: 0, direction: "alternate", easing: "spring", overshoot: 30, durationMs: 2400 },
  custom: { opacity: [0, 1] },
}

export function presetMotion(preset: MotionPreset, node: Pick<DesignNode, "kind">): MotionSpec {
  const spec: MotionSpec = { ...BASE, ...PRESETS[preset], preset, name: PRESET_LABELS[preset] }
  if (spec.svgDraw != null && node.kind !== "vector") return { ...spec, svgDraw: null, opacity: spec.opacity ?? [0, 1] }
  return spec
}

const CLEARED: Required<Pick<MotionSpec, "cubicBezier" | AnimatedKey>> = { cubicBezier: null, opacity: null, scale: null, translateX: null, translateY: null, rotate: null, blur: null, svgDraw: null }

export function motionPatch(spec: MotionSpec): MotionSpec {
  const patch: MotionSpec = { ...spec }
  for (const key of Object.keys(CLEARED) as (keyof typeof CLEARED)[]) if (spec[key] == null) Object.assign(patch, { [key]: null })
  return patch
}

export type AnimatedKey = "opacity" | "scale" | "translateX" | "translateY" | "rotate" | "blur" | "svgDraw"

export const ANIMATED: readonly { key: AnimatedKey; label: string; min: number; max: number; step: number; rest: number }[] = [
  { key: "opacity", label: "Opacity", min: 0, max: 1, step: 0.01, rest: 1 },
  { key: "scale", label: "Scale", min: 0, max: 3, step: 0.01, rest: 1 },
  { key: "translateX", label: "Translate X", min: -400, max: 400, step: 1, rest: 0 },
  { key: "translateY", label: "Translate Y", min: -400, max: 400, step: 1, rest: 0 },
  { key: "rotate", label: "Rotate (deg)", min: -720, max: 720, step: 1, rest: 0 },
  { key: "blur", label: "Blur", min: 0, max: 40, step: 0.5, rest: 0 },
  { key: "svgDraw", label: "SVG Draw", min: 0, max: 1, step: 0.01, rest: 1 },
]

function value(pair: Pair | null | undefined, at: 0 | 1, rest: number): number {
  return pair?.[at] ?? rest
}

export type MotionBase = { opacity: number; blur: number }

export function motionBase(node: Pick<DesignNode, "style">): MotionBase {
  return { opacity: node.style.opacity, blur: node.style.blur ?? 0 }
}

export function frameAt(spec: MotionSpec, at: 0 | 1, base: MotionBase = { opacity: 1, blur: 0 }): Keyframe {
  const frame: Keyframe = {}
  if (spec.translateX != null || spec.translateY != null || spec.scale != null || spec.rotate != null) {
    frame.transform = "translate(" + String(value(spec.translateX, at, 0)) + "px, " + String(value(spec.translateY, at, 0)) + "px) scale(" + String(value(spec.scale, at, 1)) + ") rotate(" + String(value(spec.rotate, at, 0)) + "deg)"
  }
  if (spec.opacity != null) frame.opacity = value(spec.opacity, at, 1) * base.opacity
  if (spec.blur != null) frame.filter = "blur(" + String(value(spec.blur, at, 0) + base.blur) + "px)"
  return frame
}

export function pathFrameAt(spec: MotionSpec, at: 0 | 1): Keyframe | null {
  if (spec.svgDraw == null) return null
  return { strokeDashoffset: String(1 - value(spec.svgDraw, at, 1)) }
}

export function motionTiming(spec: MotionSpec, easing: string): KeyframeAnimationOptions {
  return {
    duration: spec.durationMs,
    delay: spec.delayMs,
    iterations: spec.iterations === 0 ? Infinity : spec.iterations,
    direction: spec.direction,
    easing,
    fill: "both",
  }
}
