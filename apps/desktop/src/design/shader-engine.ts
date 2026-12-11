import { setShaderStatus } from "./shader-status"
import type { ShaderPreset, ShaderProps } from "./types"
import { cameraStore } from "./viewport"

export const MAX_SHADER_SLOTS = 16
const MAX_BACKING = 512
const MIN_ON_SCREEN = 24
const PIXEL_BUDGET = 1_400_000
const SETTLE_MS = 150

const VERTEX = "attribute vec2 a_pos;\nvarying vec2 v_uv;\nvoid main() {\n  v_uv = a_pos * 0.5 + 0.5;\n  gl_Position = vec4(a_pos, 0.0, 1.0);\n}\n"

export const HEADER = "precision highp float;\nvarying vec2 v_uv;\nuniform float u_time;\nuniform vec2 u_resolution;\nuniform float u_refract;\nuniform float u_depth;\nuniform float u_chroma;\nuniform float u_frost;\nuniform vec3 u_tint;\nuniform float u_opacity;\n"

const COMMON = String.raw`
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.0; a *= 0.5; } return v; }
float sdRound(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
vec3 backdrop(vec2 p) {
  float t = u_time * 0.2;
  vec3 col = mix(vec3(0.16, 0.12, 0.45), vec3(0.98, 0.45, 0.2), smoothstep(0.0, 1.0, p.x * 0.6 + p.y * 0.5));
  col = mix(col, vec3(0.95, 0.3, 0.65), smoothstep(0.45, 0.0, length(p - vec2(0.28 + 0.15 * sin(t), 0.32 + 0.1 * cos(t * 1.3)))));
  col = mix(col, vec3(0.2, 0.75, 0.95), smoothstep(0.5, 0.0, length(p - vec2(0.78 + 0.1 * cos(t * 0.9), 0.7 + 0.12 * sin(t)))));
  col = mix(col, vec3(1.0, 0.85, 0.35), smoothstep(0.3, 0.0, length(p - vec2(0.55, 0.12 + 0.08 * sin(t * 1.7)))));
  vec2 g = abs(fract(p * vec2(10.0, 6.0)) - 0.5);
  col = mix(col, vec3(1.0), 0.18 * smoothstep(0.46, 0.5, max(g.x, g.y)));
  return col;
}
`

const GLASS = String.raw`
uniform float u_liquid;
float shape(vec2 p) { return sdRound(p, u_resolution * 0.5 - 1.0, min(u_resolution.x, u_resolution.y) * 0.18); }
void main() {
  vec2 p = (v_uv - 0.5) * u_resolution;
  float d = shape(p);
  float band = min(u_resolution.x, u_resolution.y) * (0.06 + 0.22 * u_depth / 100.0);
  float rim = 1.0 - clamp(-d / band, 0.0, 1.0);
  vec2 n = normalize(vec2(shape(p + vec2(1.0, 0.0)) - shape(p - vec2(1.0, 0.0)), shape(p + vec2(0.0, 1.0)) - shape(p - vec2(0.0, 1.0))) + 1e-5);
  vec2 uv = v_uv - n * pow(rim, 2.0) * (u_refract / 100.0) * 0.14;
  uv += u_liquid * (u_refract / 100.0) * 0.012 * vec2(sin(v_uv.y * 11.0 + u_time * 1.4), cos(v_uv.x * 9.0 + u_time * 1.1));
  float ca = (u_chroma / 100.0) * 0.014 * (0.25 + rim);
  float radius = (u_frost / 100.0) * 0.035;
  vec3 col = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    float a = float(i) * 0.6981317;
    vec2 o = i == 0 ? vec2(0.0) : vec2(cos(a), sin(a)) * radius;
    col.r += backdrop(uv + o + n * ca).r;
    col.g += backdrop(uv + o).g;
    col.b += backdrop(uv + o - n * ca).b;
  }
  col /= 9.0;
  float fresnel = pow(rim, 3.0) * (0.25 + 0.55 * u_depth / 100.0);
  float spec = pow(max(dot(n, normalize(vec2(-0.55, 0.85))), 0.0), 10.0) * rim * (0.3 + u_depth / 100.0);
  col = mix(col, u_tint, 0.1) + fresnel * 0.55 + spec * 0.9;
  float alpha = smoothstep(1.0, -1.0, d) * u_opacity;
  gl_FragColor = vec4(col * alpha, alpha);
}
`

const AURORA = String.raw`
void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.25;
  float bands = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float y = 0.35 + 0.18 * fi + 0.12 * sin(uv.x * (3.0 + fi) + t * (1.0 + 0.3 * fi)) + 0.08 * fbm(vec2(uv.x * 3.0 + t, fi));
    bands += smoothstep(0.16 + u_frost / 900.0, 0.0, abs(uv.y - y)) * (0.6 - 0.15 * fi);
  }
  vec3 night = mix(vec3(0.03, 0.04, 0.12), vec3(0.08, 0.06, 0.2), uv.y);
  vec3 glow = mix(vec3(0.1, 0.95, 0.65), u_tint, 0.5 + 0.5 * sin(uv.x * 4.0 + t));
  vec3 col = night + glow * bands * (0.6 + u_depth / 150.0);
  gl_FragColor = vec4(col * u_opacity, u_opacity);
}
`

const MESH = String.raw`
void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.3;
  vec2 p0 = vec2(0.2 + 0.15 * sin(t), 0.25 + 0.1 * cos(t * 1.2));
  vec2 p1 = vec2(0.8 + 0.1 * cos(t * 0.8), 0.3 + 0.15 * sin(t * 0.9));
  vec2 p2 = vec2(0.3 + 0.12 * cos(t * 1.1), 0.8 + 0.1 * sin(t * 0.7));
  vec2 p3 = vec2(0.75 + 0.1 * sin(t * 1.3), 0.78 + 0.12 * cos(t));
  vec3 c0 = u_tint; vec3 c1 = vec3(0.49, 0.23, 0.93); vec3 c2 = vec3(0.02, 0.71, 0.83); vec3 c3 = vec3(0.99, 0.95, 0.91);
  float w0 = 1.0 / pow(distance(uv, p0) + 0.05, 2.0); float w1 = 1.0 / pow(distance(uv, p1) + 0.05, 2.0);
  float w2 = 1.0 / pow(distance(uv, p2) + 0.05, 2.0); float w3 = 1.0 / pow(distance(uv, p3) + 0.05, 2.0);
  vec3 col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / (w0 + w1 + w2 + w3);
  col += (hash(uv * u_resolution + t) - 0.5) * 0.03 * (u_frost / 50.0);
  gl_FragColor = vec4(col * u_opacity, u_opacity);
}
`

const GRAIN = String.raw`
void main() {
  vec2 uv = v_uv;
  vec3 base = mix(u_tint, u_tint * 0.45 + 0.08, uv.y + 0.15 * sin(uv.x * 3.0 + u_time * 0.4));
  float g = hash(floor(uv * u_resolution) + floor(u_time * 24.0)) - 0.5;
  vec3 col = base + g * (u_frost / 100.0) * 0.45;
  float vignette = smoothstep(1.1, 0.3, length(uv - 0.5) * (1.0 + u_depth / 100.0));
  gl_FragColor = vec4(col * vignette * u_opacity, u_opacity);
}
`

const PRESET_SOURCES: Record<Exclude<ShaderPreset, "custom">, string> = { glass: GLASS, liquid_glass: GLASS, aurora: AURORA, mesh_gradient: MESH, grain: GRAIN }

type Compiled = { program: WebGLProgram; locations: Map<string, WebGLUniformLocation | null> } | { error: string }

type View = {
  id: string
  element: HTMLElement
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D | null
  shader: ShaderProps
  granted: boolean
  onGrant: (granted: boolean) => void
  broken: boolean
  lastGood: string | null
  started: number
  dirty: boolean
}

function hashSource(source: string): string {
  let hash = 5381
  for (let at = 0; at < source.length; at += 1) hash = ((hash << 5) + hash + source.charCodeAt(at)) | 0
  return (hash >>> 0).toString(36)
}

export function customSource(shader: ShaderProps): { source: string; offset: number } {
  const body = shader.fragmentSource ?? ""
  const declared = Object.keys(shader.uniforms ?? {})
    .filter((name) => !new RegExp("uniform\\s+float\\s+u_" + name + "\\b").test(body))
    .map((name) => "uniform float u_" + name + ";\n")
    .join("")
  const prefix = HEADER + declared
  return { source: prefix + body, offset: prefix.split("\n").length - 1 }
}

export function fixLineNumbers(log: string, offset: number): string {
  return log
    .replace(/(ERROR|WARNING): (\d+):(\d+):/g, (_, kind: string, file: string, line: string) => kind + ": " + file + ":" + String(Math.max(1, Number(line) - offset)) + ":")
    .split(String.fromCharCode(0))
    .join("")
    .trim()
}

class Engine {
  private canvas = document.createElement("canvas")
  private gl: WebGLRenderingContext | null
  private buffer: WebGLBuffer | null = null
  private programs = new Map<string, Compiled>()
  private blocked = new Set<string>()
  private views = new Set<View>()
  private frame = 0
  private evaluating = 0
  private moving = 0
  private lastCompiled: { key: string; at: number } | null = null
  private reduced = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null
  private observer: IntersectionObserver | null = typeof IntersectionObserver === "function" ? new IntersectionObserver(() => {
    this.schedule()
  }) : null

  constructor() {
    this.canvas.width = MAX_BACKING
    this.canvas.height = MAX_BACKING
    const options: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: false, powerPreference: "low-power" }
    this.gl = this.canvas.getContext("webgl2", options) ?? this.canvas.getContext("webgl", options)
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault()
      if (this.lastCompiled !== null && performance.now() - this.lastCompiled.at < 3000 && this.lastCompiled.key.startsWith("custom:")) this.blocked.add(this.lastCompiled.key)
      this.programs.clear()
      this.buffer = null
      for (const view of this.views) this.grant(view, false)
    })
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.setup()
      this.schedule()
    })
    this.setup()
    cameraStore.subscribe(() => {
      clearTimeout(this.moving)
      this.moving = window.setTimeout(() => {
        this.moving = 0
        this.schedule()
      }, SETTLE_MS)
    })
    window.addEventListener("resize", () => {
      this.schedule()
    })
  }

  get supported(): boolean {
    return this.gl !== null && !this.gl.isContextLost()
  }

  private setup() {
    const gl = this.gl
    if (gl === null) return
    this.buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  }

  register(view: View) {
    this.views.add(view)
    this.observer?.observe(view.element)
    if (!this.supported) setShaderStatus(view.id, { state: "unsupported" })
    this.schedule()
  }

  unregister(view: View) {
    this.views.delete(view)
    this.observer?.unobserve(view.element)
    view.canvas.width = 0
    view.canvas.height = 0
    if (![...this.views].some((other) => other.id === view.id)) setShaderStatus(view.id, null)
    this.prune()
    this.schedule()
  }

  update(view: View, shader: ShaderProps) {
    view.shader = shader
    view.dirty = true
    this.prune()
    this.schedule()
  }

  private prune() {
    const keep = new Set<string>()
    for (const view of this.views) {
      if (view.shader.preset === "custom") keep.add("custom:" + hashSource(customSource(view.shader).source))
      if (view.lastGood !== null) keep.add(view.lastGood)
    }
    for (const [key, compiled] of this.programs) {
      if (!key.startsWith("custom:") || keep.has(key)) continue
      if (this.gl !== null && "program" in compiled) this.gl.deleteProgram(compiled.program)
      this.programs.delete(key)
    }
  }

  schedule() {
    if (this.evaluating !== 0) return
    this.evaluating = requestAnimationFrame(() => {
      this.evaluating = 0
      this.evaluate()
    })
  }

  private evaluate() {
    if (!this.supported) return
    const width = window.innerWidth
    const height = window.innerHeight
    const ranked = [...this.views]
      .map((view) => ({ view, box: view.element.getBoundingClientRect() }))
      .filter(({ view, box }) => view.element.isConnected && box.right > 0 && box.bottom > 0 && box.left < width && box.top < height && Math.min(box.width, box.height) >= MIN_ON_SCREEN)
      .sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height)
      .slice(0, MAX_SHADER_SLOTS)
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const sizes = new Map(
      ranked.map(({ view, box }) => {
        const scale = Math.min(1, MAX_BACKING / Math.max(box.width * dpr, box.height * dpr))
        return [view, { w: Math.max(1, Math.round(box.width * dpr * scale)), h: Math.max(1, Math.round(box.height * dpr * scale)) }] as const
      }),
    )
    const pixels = [...sizes.values()].reduce((sum, size) => sum + size.w * size.h, 0)
    const shrink = pixels > PIXEL_BUDGET ? Math.sqrt(PIXEL_BUDGET / pixels) : 1
    for (const view of this.views) {
      const size = sizes.get(view)
      if (size === undefined) {
        this.grant(view, false)
        continue
      }
      const w = Math.max(1, Math.round(size.w * shrink))
      const h = Math.max(1, Math.round(size.h * shrink))
      if (view.canvas.width !== w || view.canvas.height !== h) {
        view.canvas.width = w
        view.canvas.height = h
        view.dirty = true
      }
      this.grant(view, true)
    }
    this.loop()
  }

  private grant(view: View, granted: boolean) {
    if (view.granted === granted) return
    view.granted = granted
    view.broken = false
    view.dirty = true
    if (!granted) {
      view.canvas.width = 0
      view.canvas.height = 0
      setShaderStatus(view.id, { state: "fallback" })
    }
    view.onGrant(granted)
  }

  private loop() {
    if (this.frame !== 0) return
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0
      let animate = false
      for (const view of this.views) {
        if (!view.granted || !view.shader.enabled) continue
        const moving = view.shader.speed > 0 && this.reduced?.matches !== true
        if (view.dirty || (moving && this.moving === 0)) this.render(view, now)
        if (moving) animate = true
      }
      if (animate) this.loop()
    })
  }

  private compile(key: string, source: string, offset: number): Compiled {
    const cached = this.programs.get(key)
    if (cached !== undefined) return cached
    const gl = this.gl
    if (gl === null) return { error: "WebGL is not available" }
    if (this.blocked.has(key)) return { error: "This shader lost the GPU context and stays disabled until its source changes." }
    this.lastCompiled = { key, at: performance.now() }
    const stage = (type: number, text: string): WebGLShader | string => {
      const shader = gl.createShader(type)
      if (shader === null) return "could not create a shader"
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
        const log = fixLineNumbers(gl.getShaderInfoLog(shader) ?? "compile failed", type === gl.FRAGMENT_SHADER ? offset : 0)
        gl.deleteShader(shader)
        return log
      }
      return shader
    }
    const vertex = stage(gl.VERTEX_SHADER, VERTEX)
    const fragment = stage(gl.FRAGMENT_SHADER, source)
    let result: Compiled
    if (typeof vertex === "string" || typeof fragment === "string") result = { error: typeof fragment === "string" ? fragment : typeof vertex === "string" ? vertex : "compile failed" }
    else {
      const program = gl.createProgram()
      gl.attachShader(program, vertex)
      gl.attachShader(program, fragment)
      gl.bindAttribLocation(program, 0, "a_pos")
      gl.linkProgram(program)
      gl.deleteShader(vertex)
      gl.deleteShader(fragment)
      if (gl.getProgramParameter(program, gl.LINK_STATUS) === true) result = { program, locations: new Map() }
      else {
        result = { error: gl.getProgramInfoLog(program) ?? "link failed" }
        gl.deleteProgram(program)
      }
    }
    this.programs.set(key, result)
    return result
  }

  private programFor(view: View): { key: string; compiled: Compiled } {
    const shader = view.shader
    if (shader.preset !== "custom") {
      const key = shader.preset === "liquid_glass" ? "glass" : shader.preset
      return { key, compiled: this.compile(key, HEADER + COMMON + PRESET_SOURCES[shader.preset], 0) }
    }
    const { source, offset } = customSource(shader)
    const key = "custom:" + hashSource(source)
    return { key, compiled: this.compile(key, source, offset) }
  }

  private render(view: View, now: number) {
    const gl = this.gl
    if (gl === null || gl.isContextLost() || this.buffer === null) return
    view.dirty = false
    const { key, compiled } = this.programFor(view)
    let active = compiled
    if ("error" in compiled) {
      const fallback = view.lastGood === null ? undefined : this.programs.get(view.lastGood)
      const usable = fallback !== undefined && "program" in fallback
      setShaderStatus(view.id, { state: "error", message: compiled.error, usingLastGood: usable })
      if (!usable) {
        if (!view.broken) {
          view.broken = true
          view.onGrant(false)
        }
        return
      }
      active = fallback
    } else {
      view.lastGood = key
      setShaderStatus(view.id, { state: "live" })
      if (view.broken) {
        view.broken = false
        view.onGrant(true)
      }
    }
    if ("error" in active) return
    const { width, height } = view.canvas
    if (width === 0 || height === 0) return
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(active.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    const shader = view.shader
    const set = (name: string, apply: (location: WebGLUniformLocation) => void) => {
      if (!active.locations.has(name)) active.locations.set(name, gl.getUniformLocation(active.program, name))
      const location = active.locations.get(name)
      if (location != null) apply(location)
    }
    const time = this.reduced?.matches === true ? 0 : ((now - view.started) / 1000) * shader.speed
    const tint = resolveColor(shader.tint, view.element)
    set("u_time", (location) => {
      gl.uniform1f(location, time)
    })
    set("u_resolution", (location) => {
      gl.uniform2f(location, width, height)
    })
    for (const [name, value] of [
      ["u_refract", shader.refract],
      ["u_depth", shader.depth],
      ["u_chroma", shader.chroma],
      ["u_frost", shader.frost],
      ["u_opacity", shader.opacity],
      ["u_liquid", shader.preset === "liquid_glass" ? 1 : 0],
      ...Object.entries(shader.uniforms ?? {}).map(([uniform, amount]) => ["u_" + uniform, amount] as const),
    ] as const) {
      if (value !== null)
        set(name, (location) => {
          gl.uniform1f(location, value)
        })
    }
    set("u_tint", (location) => {
      gl.uniform3f(location, tint[0], tint[1], tint[2])
    })
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    view.context ??= view.canvas.getContext("2d")
    const context = view.context
    if (context === null) return
    context.clearRect(0, 0, width, height)
    context.drawImage(this.canvas, 0, MAX_BACKING - height, width, height, 0, 0, width, height)
  }
}

const colorCache = new Map<string, [number, number, number]>()
let probe: CanvasRenderingContext2D | null = null

export function resolveColor(color: string, element: Element): [number, number, number] {
  const token = /^var\((--[\w-]+)\)$/.exec(color)?.[1]
  const value = token === undefined ? color : getComputedStyle(element).getPropertyValue(token).trim() || "#ffffff"
  const cached = colorCache.get(value)
  if (cached !== undefined) return cached
  probe ??= document.createElement("canvas").getContext("2d")
  let rgb: [number, number, number] = [1, 1, 1]
  if (probe !== null) {
    probe.fillStyle = "#ffffff"
    probe.fillStyle = value
    const normalized = typeof probe.fillStyle === "string" ? probe.fillStyle : "#ffffff"
    const hex = /^#([0-9a-f]{6})$/i.exec(normalized)?.[1]
    const parts = /rgba?\(([^)]+)\)/.exec(normalized)?.[1]?.split(",").map(Number)
    if (hex !== undefined) rgb = [Number.parseInt(hex.slice(0, 2), 16) / 255, Number.parseInt(hex.slice(2, 4), 16) / 255, Number.parseInt(hex.slice(4, 6), 16) / 255]
    else if (parts !== undefined) rgb = [(parts[0] ?? 255) / 255, (parts[1] ?? 255) / 255, (parts[2] ?? 255) / 255]
  }
  if (colorCache.size > 256) colorCache.clear()
  colorCache.set(value, rgb)
  return rgb
}

let engine: Engine | null = null

export type ShaderHandle = { update: (shader: ShaderProps) => void; dispose: () => void; supported: boolean }

export function attachShader(id: string, element: HTMLElement, canvas: HTMLCanvasElement, shader: ShaderProps, onGrant: (granted: boolean) => void): ShaderHandle {
  engine ??= new Engine()
  const current = engine
  const view: View = { id, element, canvas, context: null, shader, granted: false, onGrant, lastGood: null, broken: false, started: performance.now(), dirty: true }
  current.register(view)
  return {
    supported: current.supported,
    update: (next) => {
      current.update(view, next)
    },
    dispose: () => {
      current.unregister(view)
    },
  }
}
