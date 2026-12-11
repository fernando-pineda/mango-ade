import type { CSSProperties } from "react"

import type { ShaderPreset, ShaderProps } from "./types"

export const SHADER_LABELS: Record<ShaderPreset, string> = {
  glass: "Glass",
  liquid_glass: "Liquid Glass",
  aurora: "Aurora",
  mesh_gradient: "Mesh Gradient",
  grain: "Grain",
  custom: "Custom GLSL",
}

export const SAMPLE_SHADER = "void main() {\n  vec2 uv = v_uv;\n  float wave = sin(uv.x * 10.0 + u_time * 2.0) * 0.5 + 0.5;\n  vec3 color = mix(u_tint, vec3(uv, 1.0), wave * u_warp);\n  gl_FragColor = vec4(color * u_opacity, u_opacity);\n}\n"

export function newShader(preset: ShaderPreset): ShaderProps {
  const base: ShaderProps = { enabled: true, preset, refract: 55, depth: 45, chroma: 35, frost: 25, tint: "#ffffff", opacity: 1, speed: 1 }
  if (preset === "custom") return { ...base, tint: "#ff6b00", fragmentSource: SAMPLE_SHADER, uniforms: { warp: 0.6 } }
  if (preset === "aurora") return { ...base, tint: "#7c3aed" }
  if (preset === "mesh_gradient") return { ...base, tint: "#ff6b00" }
  if (preset === "grain") return { ...base, tint: "#111214", frost: 40 }
  return base
}

export function shaderFallback(shader: ShaderProps): CSSProperties {
  const tint = shader.tint
  const strength = Math.round(shader.depth * 0.5)
  const backgrounds: Record<ShaderPreset, string> = {
    glass: "linear-gradient(135deg, rgb(255 255 255 / 0.55), rgb(255 255 255 / 0.08) 55%, rgb(255 255 255 / 0.25))",
    liquid_glass: "radial-gradient(120% 90% at 20% 10%, rgb(255 255 255 / 0.6), rgb(255 255 255 / 0.05) 60%), linear-gradient(160deg, rgb(255 255 255 / 0.2), transparent)",
    aurora: "radial-gradient(80% 60% at 20% 30%, " + tint + ", transparent 70%), radial-gradient(70% 60% at 80% 70%, #10b981, transparent 70%), linear-gradient(180deg, #0b1020, #1e1b4b)",
    mesh_gradient: "radial-gradient(60% 60% at 15% 20%, " + tint + ", transparent 70%), radial-gradient(60% 60% at 85% 25%, #7c3aed, transparent 70%), radial-gradient(70% 70% at 50% 90%, #06b6d4, transparent 70%), #fdf2e9",
    grain: "repeating-radial-gradient(circle at 30% 30%, rgb(255 255 255 / 0.06) 0 1px, transparent 1px 3px), linear-gradient(135deg, " + tint + ", #3f3f46)",
    custom: "repeating-linear-gradient(135deg, " + tint + " 0 12px, transparent 12px 24px)",
  }
  const glass = shader.preset === "glass" || shader.preset === "liquid_glass"
  return {
    background: backgrounds[shader.preset],
    opacity: shader.opacity,
    borderRadius: "inherit",
    boxShadow: glass ? "inset 0 1px 0 rgb(255 255 255 / 0.7), inset 0 0 0 1px rgb(255 255 255 / " + String(0.2 + strength / 250) + ")" : undefined,
  }
}
