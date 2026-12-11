export type GradientStop = { color: string; at: number }
export type Gradient = { type: "linear" | "radial"; angle: number; stops: GradientStop[] }

function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < value.length; at += 1) {
    const char = value[at]
    if (char === "(") depth += 1
    else if (char === ")") depth -= 1
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, at).trim())
      start = at + 1
    }
  }
  parts.push(value.slice(start).trim())
  return parts.filter((part) => part !== "")
}

function parseStop(part: string, index: number, count: number): GradientStop {
  const match = /^(.*?)\s+(-?\d+(?:\.\d+)?)%$/.exec(part)
  if (match !== null) return { color: (match[1] as string).trim(), at: Number(match[2]) }
  return { color: part, at: count <= 1 ? 0 : Math.round((index / (count - 1)) * 100) }
}

export function parseGradient(fill: string | null | undefined): Gradient | null {
  const match = /^(linear|radial)-gradient\((.*)\)$/i.exec((fill ?? "").trim())
  if (match === null) return null
  const type = (match[1] as string).toLowerCase() as Gradient["type"]
  const parts = splitTopLevel(match[2] as string)
  let angle = 180
  const head = parts[0] ?? ""
  if (type === "linear" && /^-?\d+(\.\d+)?deg$/.test(head)) {
    angle = Number.parseFloat(head)
    parts.shift()
  } else if (type === "linear" && head.startsWith("to ")) {
    const sides: Record<string, number> = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to bottom right": 135, "to bottom left": 225, "to top left": 315 }
    angle = sides[head] ?? 180
    parts.shift()
  } else if (type === "radial" && (head.startsWith("circle") || head.startsWith("ellipse") || head.startsWith("at "))) {
    parts.shift()
  }
  if (parts.length < 2) return null
  return { type, angle, stops: parts.map((part, index) => parseStop(part, index, parts.length)) }
}

export function serializeGradient(gradient: Gradient): string {
  const stops = [...gradient.stops].sort((a, b) => a.at - b.at).map((stop) => `${stop.color} ${String(Math.round(stop.at * 10) / 10)}%`)
  return gradient.type === "linear" ? `linear-gradient(${String(Math.round(gradient.angle))}deg, ${stops.join(", ")})` : `radial-gradient(circle at 50% 50%, ${stops.join(", ")})`
}

export function firstStopColor(fill: string | null | undefined): string | null {
  return parseGradient(fill)?.stops[0]?.color ?? null
}
