import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { useState } from "react"

import { cx } from "@/utils/cx"

import { Choice, ColorField, ICON_BUTTON, LABEL, Section, Slider, TextField, Toggle } from "./fields"
import { newShader, SHADER_LABELS } from "./shader-presets"
import { shaderStatusKey, shaderStatusStore } from "./shader-status"
import type { Setter } from "./style-sections"
import { SHADER_PRESETS, type DesignNode, type ShaderProps } from "./types"

const UNIFORM = /^[a-z][a-z0-9_]{0,31}$/

function StatusBadge({ node, page }: { node: DesignNode; page: number }) {
  const status = shaderStatusStore.use((map) => map.get(shaderStatusKey(page, node.id)))
  if (status === undefined) return <span className="text-caption-2-medium text-text-tertiary" data-shader-status="pending">Waiting for render</span>
  if (status.state === "error") {
    return (
      <div className="flex flex-col gap-1" data-shader-status="error">
        <span className="self-start rounded-md bg-[#dc2626]/12 px-1.5 py-px text-caption-2-medium text-[#dc2626]">{status.usingLastGood ? "Compile error, showing last valid shader" : "Compile error"}</span>
        <pre className="m-0 max-h-32 overflow-auto rounded-md bg-[#0f1115] p-2 font-mono text-[11px] leading-[1.4] whitespace-pre-wrap text-[#fca5a5]" data-shader-error="">
          {status.message}
        </pre>
      </div>
    )
  }
  const text = status.state === "live" ? "Compiled, rendering live" : status.state === "unsupported" ? "WebGL unavailable, CSS fallback" : "CSS fallback (off screen, small or over the GPU budget)"
  return (
    <span className={cx("self-start rounded-md px-1.5 py-px text-caption-2-medium", status.state === "live" ? "bg-[#16a34a]/12 text-[#16a34a]" : "bg-background-tertiary-default text-text-secondary")} data-shader-status={status.state}>
      {text}
    </span>
  )
}

export function ShaderSection({ node, page, set }: { node: DesignNode; page: number; set: Setter }) {
  const shader = node.shader
  const [codeOpen, setCodeOpen] = useState(true)
  const [uniformName, setUniformName] = useState("")
  const change = (patch: Partial<ShaderProps>, key: string | null = null) => {
    set({ shader: patch }, key)
  }
  if (shader == null) {
    return (
      <Section title="Shader">
        <p className="text-caption-1-regular text-text-tertiary">Render a live WebGL effect behind this layer.</p>
        <div className="grid grid-cols-2 gap-1.5">
          {SHADER_PRESETS.map((preset) => (
            <button key={preset} className="flex h-7 cursor-pointer items-center gap-1 rounded-md bg-background-tertiary-default px-2 text-caption-1-medium text-text-secondary hover:text-text-primary" data-add-shader={preset} type="button" onClick={() => {
              set({ shader: newShader(preset) })
            }}>
              <RiAddLine aria-hidden size={12} />
              {SHADER_LABELS[preset]}
            </button>
          ))}
        </div>
      </Section>
    )
  }
  const uniforms = Object.entries(shader.uniforms ?? {}).filter((entry): entry is [string, number] => entry[1] !== null)
  return (
    <Section action={
      <div className="flex items-center gap-1">
        <Toggle label={shader.enabled ? "Shader on" : "Shader off"} pressed={shader.enabled} onChange={(enabled) => {
          change({ enabled })
        }}>{shader.enabled ? "On" : "Off"}</Toggle>
        <button aria-label="Remove shader" className={ICON_BUTTON} type="button" onClick={() => {
          set({ shader: null })
        }}>
          <RiDeleteBinLine aria-hidden size={13} />
        </button>
      </div>
    } title="Shader">
      <Choice label="Preset" options={SHADER_PRESETS.map((preset) => ({ value: preset, label: SHADER_LABELS[preset] }))} value={shader.preset} onChange={(preset) => {
        set({ shader: preset === "custom" && shader.fragmentSource == null ? { ...newShader("custom"), enabled: shader.enabled } : { preset } })
      }} />
      <StatusBadge node={node} page={page} />
      <div className="grid grid-cols-2 gap-x-3 gap-y-2" data-shader-sliders="">
        <Slider live label="Refract" max={100} min={0} value={shader.refract} onCommit={(refract) => {
          change({ refract }, "shader-refract")
        }} />
        <Slider live label="Depth" max={100} min={0} value={shader.depth} onCommit={(depth) => {
          change({ depth }, "shader-depth")
        }} />
        <Slider live label="Chroma" max={100} min={0} value={shader.chroma} onCommit={(chroma) => {
          change({ chroma }, "shader-chroma")
        }} />
        <Slider live label="Frost" max={100} min={0} value={shader.frost} onCommit={(frost) => {
          change({ frost }, "shader-frost")
        }} />
        <Slider live label="Opacity" max={1} min={0} step={0.01} value={shader.opacity} onCommit={(opacity) => {
          change({ opacity }, "shader-opacity")
        }} />
        <Slider live label="Speed" max={10} min={0} step={0.1} value={shader.speed} onCommit={(speed) => {
          change({ speed }, "shader-speed")
        }} />
      </div>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <ColorField label="Tint" value={shader.tint} onCommit={(tint) => {
            change({ tint }, "shader-tint")
          }} />
        </div>
        <Toggle label="Animated" pressed={shader.speed > 0} onChange={(animated) => {
          change({ speed: animated ? 1 : 0 })
        }} />
      </div>
      {shader.preset === "custom" ? (
        <div className="flex flex-col gap-2">
          <button aria-expanded={codeOpen} className="flex h-6 items-center gap-1 self-start text-caption-1-semibold text-text-primary" type="button" onClick={() => {
            setCodeOpen((open) => !open)
          }}>
            {codeOpen ? "▾" : "▸"} GLSL fragment shader
          </button>
          {codeOpen ? (
            <>
              <p className="text-caption-2-regular text-text-tertiary">GLSL ES 1.00. Predeclared: v_uv, u_time, u_resolution, u_refract, u_depth, u_chroma, u_frost, u_tint, u_opacity, plus u_name for each uniform below.</p>
              <TextField label="GLSL source" mono multiline value={shader.fragmentSource ?? ""} onCommit={(fragmentSource) => {
                change({ fragmentSource })
              }} />
            </>
          ) : null}
          <span className={LABEL}>Uniforms</span>
          {uniforms.map(([name, value]) => (
            <div key={name} className="flex items-end gap-1" data-uniform={name}>
              <div className="min-w-0 flex-1">
                <Slider label={"u_" + name} max={Math.max(1, Math.abs(value) * 2)} min={Math.min(0, value * 2)} step={0.01} value={value} onCommit={(next) => {
                  change({ uniforms: { [name]: next } }, "shader-uniform-" + name)
                }} />
              </div>
              <button aria-label={"Remove uniform " + name} className={ICON_BUTTON} type="button" onClick={() => {
                change({ uniforms: { [name]: null } })
              }}>
                <RiDeleteBinLine aria-hidden size={12} />
              </button>
            </div>
          ))}
          <form className="flex items-end gap-1" onSubmit={(event) => {
            event.preventDefault()
            const name = uniformName.trim()
            if (!UNIFORM.test(name) || uniforms.length >= 16) return
            change({ uniforms: { [name]: 0.5 } })
            setUniformName("")
          }}>
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className={LABEL}>New uniform</span>
              <input aria-label="New uniform" className="h-7 w-full rounded-md bg-background-tertiary-default px-2 font-mono text-[12px] text-text-primary outline-none" placeholder="warp" value={uniformName} onChange={(event) => {
                setUniformName(event.target.value)
              }} onKeyDown={(event) => {
                event.stopPropagation()
              }} />
            </label>
            <button aria-label="Add uniform" className={ICON_BUTTON} type="submit">
              <RiAddLine aria-hidden size={14} />
            </button>
          </form>
        </div>
      ) : null}
    </Section>
  )
}
