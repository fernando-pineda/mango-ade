import type { Easing, MotionSpec } from "./types"

const SAMPLES = 48

export function dampingFor(easing: Easing, overshoot: number): number {
  const amount = Math.min(100, Math.max(0, overshoot)) / 100
  const peak = easing === "bouncy" ? 0.04 + amount * 0.56 : amount * 0.45
  if (peak <= 0.0005) return 1
  const log = Math.log(peak)
  return -log / Math.sqrt(Math.PI * Math.PI + log * log)
}

export function springAt(zeta: number, t: number): number {
  const omega = settleOmega(zeta)
  if (zeta >= 1) return 1 - (1 + omega * t) * Math.exp(-omega * t)
  const damped = omega * Math.sqrt(1 - zeta * zeta)
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega) / damped) * Math.sin(damped * t))
}

function settleOmega(zeta: number): number {
  return zeta >= 1 ? 9.23 : Math.min(32, Math.log(100) / Math.max(0.05, zeta))
}

export function springSamples(zeta: number, count = SAMPLES): number[] {
  const values: number[] = []
  for (let at = 0; at <= count; at += 1) values.push(at === count ? 1 : springAt(zeta, at / count))
  return values
}

export function springLinear(zeta: number): string {
  return `linear(${springSamples(zeta).map((value) => String(Math.round(value * 10_000) / 10_000)).join(", ")})`
}

export function overshootBezier(zeta: number): [number, number, number, number] {
  const peak = zeta >= 1 ? 0 : Math.exp((-zeta * Math.PI) / Math.sqrt(1 - zeta * zeta))
  return [0.34, Math.round((1 + peak * 2.2) * 1000) / 1000, 0.64, 1]
}

const NAMED: Record<"ease" | "ease_in" | "ease_out" | "ease_in_out" | "linear", [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  ease_in: [0.42, 0, 1, 1],
  ease_out: [0, 0, 0.58, 1],
  ease_in_out: [0.42, 0, 0.58, 1],
  linear: [0, 0, 1, 1],
}

let linearSupport: boolean | null = null

export function supportsLinearEasing(): boolean {
  linearSupport ??= typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("transition-timing-function", "linear(0, 0.5, 1)")
  return linearSupport
}

export function easingCss(spec: Pick<MotionSpec, "easing" | "overshoot" | "cubicBezier">, linear = supportsLinearEasing()): string {
  if (spec.easing === "bouncy" || spec.easing === "spring") {
    const zeta = dampingFor(spec.easing, spec.overshoot)
    return linear ? springLinear(zeta) : `cubic-bezier(${overshootBezier(zeta).join(", ")})`
  }
  const points = spec.easing === "custom_bezier" ? (spec.cubicBezier ?? NAMED.ease) : NAMED[spec.easing]
  return `cubic-bezier(${points.join(", ")})`
}

function bezierAt(points: readonly [number, number, number, number], x: number): number {
  const [x1, y1, x2, y2] = points
  const curve = (a: number, b: number, t: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const mid = (low + high) / 2
    if (curve(x1, x2, mid) < x) low = mid
    else high = mid
  }
  return curve(y1, y2, (low + high) / 2)
}

export function easingCurve(spec: Pick<MotionSpec, "easing" | "overshoot" | "cubicBezier">, count = 40): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = []
  for (let at = 0; at <= count; at += 1) {
    const x = at / count
    let y: number
    if (spec.easing === "bouncy" || spec.easing === "spring") y = at === count ? 1 : springAt(dampingFor(spec.easing, spec.overshoot), x)
    else y = bezierAt(spec.easing === "custom_bezier" ? (spec.cubicBezier ?? NAMED.ease) : NAMED[spec.easing], x)
    points.push({ x, y })
  }
  return points
}
