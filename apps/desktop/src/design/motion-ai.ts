import { presetMotion } from "./motion-spec"
import type { DesignNode, MotionSpec, MotionTrigger, Pair } from "./types"

export type CompiledMotion = { spec: MotionSpec; notes: string[] }

const LETTER = "a-záéíóúñü"

function has(text: string, words: readonly string[]): boolean {
  return words.some((word) => new RegExp("(^|[^" + LETTER + "])" + word, "i").test(text))
}

const DELAY = /(delay|retraso|retras|después de|despues de|after|tras|wait|espera)[^.;]*/gi

function milliseconds(text: string): number | null {
  const match = /(\d+(?:[.,]\d+)?)\s*(ms|milisegundos?|milliseconds?|segundos?|seconds?|secs?|seg|s)(?![a-z])/i.exec(text)
  if (match === null) return null
  const amount = Number((match[1] as string).replace(",", "."))
  return /^m/i.test(match[2] as string) ? amount : amount * 1000
}

function distance(text: string, fallback: number): number {
  const match = /(\d+(?:\.\d+)?)\s*px/i.exec(text)
  return match === null ? fallback : Math.min(10_000, Number(match[1]))
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

function pair(from: number, to: number): Pair {
  return [from, to]
}

export function compileMotion(prompt: string, node: Pick<DesignNode, "kind">): CompiledMotion {
  const text = prompt.toLowerCase().normalize("NFC")
  const notes: string[] = []
  let spec: MotionSpec = { ...presetMotion("custom", node), opacity: null }
  if (has(text, ["svg", "draw", "trace", "dibuj", "traz", "stroke"])) {
    if (node.kind === "vector") {
      spec = presetMotion("svg_draw", node)
      notes.push("draws the vector stroke")
    } else notes.push("SVG draw needs a vector layer, so it was skipped")
  }
  if (has(text, ["shimmer", "glass", "brillo", "destello", "cristal", "vidrio"])) {
    spec = presetMotion("glass_shimmer", node)
    notes.push("glass shimmer loop")
  }
  if (has(text, ["float", "flot", "levit"])) {
    spec = presetMotion("float", node)
    notes.push("floats up and down")
  }
  if (has(text, ["pulse", "puls", "heartbeat", "latido", "breath", "respir"])) {
    spec = presetMotion("pulse", node)
    notes.push("pulses")
  }
  if (has(text, ["spin", "rotat", "rota", "gir", "turn", "vuelta"])) {
    const degrees = /(-?\d+)\s*(deg|°|grados?|degrees?)/i.exec(text)
    const turn = degrees === null ? 360 : clamp(Number(degrees[1]), -3600, 3600)
    spec = degrees === null && has(text, ["spin", "gir", "loop", "infinit", "forever", "siempre", "bucle"]) ? { ...presetMotion("spin", node), rotate: pair(0, turn) } : { ...spec, rotate: pair(0, turn) }
    notes.push("rotates " + String(turn) + " degrees")
  }
  if (has(text, ["fade out", "desvanec", "disappear", "desaparec", "ocult"])) {
    spec = { ...spec, opacity: pair(1, 0) }
    notes.push("fades out")
  } else if (has(text, ["fade", "aparec", "appear", "opacity", "opacidad", "reveal", "revel", "entra", "enter"])) {
    spec = { ...spec, opacity: pair(0, 1) }
    notes.push("fades in")
  }
  const shift = distance(text, 32)
  if (has(text, ["slide up", "from below", "from the bottom", "desde abajo", "sube", "subir", "rise", "up", "hacia arriba"])) {
    spec = { ...spec, preset: spec.preset === "custom" ? "slide_up" : spec.preset, translateY: pair(shift, 0), opacity: spec.opacity ?? pair(0, 1) }
    notes.push("slides up " + String(shift) + " px")
  } else if (has(text, ["slide down", "from above", "from the top", "desde arriba", "baja", "bajar", "drop", "down", "hacia abajo", "cae"])) {
    spec = { ...spec, preset: spec.preset === "custom" ? "slide_down" : spec.preset, translateY: pair(-shift, 0), opacity: spec.opacity ?? pair(0, 1) }
    notes.push("slides down " + String(shift) + " px")
  }
  if (has(text, ["from the left", "from left", "desde la izquierda", "izquierda", "left"])) {
    spec = { ...spec, translateX: pair(-shift, 0), opacity: spec.opacity ?? pair(0, 1) }
    notes.push("slides in from the left")
  } else if (has(text, ["from the right", "from right", "desde la derecha", "derecha", "right"])) {
    spec = { ...spec, translateX: pair(shift, 0), opacity: spec.opacity ?? pair(0, 1) }
    notes.push("slides in from the right")
  }
  if (has(text, ["pop", "zoom", "grow", "crece", "crec", "escala", "scale", "agrand"])) {
    spec = { ...spec, preset: spec.preset === "custom" ? "pop_bouncy" : spec.preset, scale: pair(0.6, 1), opacity: spec.opacity ?? pair(0, 1) }
    notes.push("scales up from 60%")
  } else if (has(text, ["shrink", "encog", "achic"])) {
    spec = { ...spec, scale: pair(1.2, 1) }
    notes.push("shrinks into place")
  }
  if (has(text, ["blur", "desenfoq", "difumin", "borros"])) {
    spec = { ...spec, blur: pair(8, 0) }
    notes.push("unblurs")
  }
  if (has(text, ["bouncy", "bounce", "rebot", "elastic", "elástic", "jelly", "gelatin"])) {
    spec = { ...spec, easing: "bouncy", overshoot: has(text, ["very", "muy", "super", "extra"]) ? 85 : 60 }
    notes.push("bouncy spring easing")
  } else if (has(text, ["spring", "resorte", "muelle"])) {
    spec = { ...spec, easing: "spring", overshoot: 35 }
    notes.push("spring easing")
  } else if (has(text, ["linear", "lineal", "constant"])) {
    spec = { ...spec, easing: "linear" }
  } else if (has(text, ["gentle", "suave", "smooth", "calm", "tranquil", "delicad"])) {
    spec = { ...spec, easing: "ease_in_out", durationMs: Math.max(spec.durationMs, 900) }
    notes.push("gentle ease in out")
  } else if (has(text, ["snappy", "snap", "ágil", "agil", "crisp", "punchy"])) {
    spec = { ...spec, easing: "ease_out", durationMs: Math.min(spec.durationMs, 260) }
    notes.push("snappy ease out")
  }
  if (has(text, ["slow", "lent", "despacio"])) spec = { ...spec, durationMs: spec.durationMs * 1.6 }
  if (has(text, ["fast", "rápid", "rapid", "quick", "veloz"])) spec = { ...spec, durationMs: spec.durationMs * 0.6 }
  const delayText = text.match(DELAY)?.join(" ") ?? ""
  const delay = delayText === "" ? null : milliseconds(delayText)
  if (delay !== null) {
    spec = { ...spec, delayMs: clamp(delay, 0, 5000) }
    notes.push("waits " + String(Math.round(spec.delayMs)) + " ms")
  }
  const duration = milliseconds(text.replace(DELAY, " "))
  if (duration !== null) spec = { ...spec, durationMs: duration }
  const times = /(\d+)\s*(times|veces)/i.exec(text)
  if (has(text, ["loop", "infinit", "forever", "siempre", "bucle", "repeat", "repet", "continu"])) spec = { ...spec, trigger: "loop", iterations: 0 }
  else if (times !== null) spec = { ...spec, iterations: clamp(Number(times[1]), 1, 100) }
  if (has(text, ["alternate", "altern", "yoyo", "ida y vuelta", "back and forth", "vaivén"])) spec = { ...spec, direction: "alternate" }
  else if (has(text, ["reverse", "revers", "invert"])) spec = { ...spec, direction: "reverse" }
  const trigger: MotionTrigger | null = has(text, ["hover", "pasar el mouse", "pasar el ratón", "al pasar", "mouse over"]) ? "hover" : has(text, ["click", "clic", "tap", "toque", "pulsar", "press"]) ? "click" : has(text, ["on load", "al cargar", "mount", "al entrar", "on enter", "al abrir"]) ? "mount" : null
  if (trigger !== null) spec = { ...spec, trigger }
  if ([spec.opacity, spec.scale, spec.translateX, spec.translateY, spec.rotate, spec.blur, spec.svgDraw].every((value) => value == null)) {
    spec = presetMotion("fade_in", node)
    notes.push("no motion words found, so it fades in")
  }
  const durationMs = Math.round(clamp(spec.durationMs, 50, 10_000))
  const name = Array.from(prompt.trim().replace(/\s+/g, " ")).slice(0, 64).join("")
  const summary = String(durationMs) + " ms, " + spec.easing.replace(/_/g, " ") + (spec.trigger === "mount" ? "" : ", on " + spec.trigger)
  return { spec: { ...spec, durationMs, name: name === "" ? spec.name : name }, notes: [...new Set(notes), summary] }
}
