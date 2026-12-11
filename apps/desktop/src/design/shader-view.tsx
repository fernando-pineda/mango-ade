import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { attachShader, type ShaderHandle } from "./shader-engine"
import { shaderFallback } from "./shader-presets"
import { shaderStatusKey } from "./shader-status"
import type { DesignNode, ShaderProps } from "./types"

export default function ShaderView({ node, shader, page }: { node: DesignNode; shader: ShaderProps; page: number | null }) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const handle = useRef<ShaderHandle | null>(null)
  const latest = useRef(shader)
  const [granted, setGranted] = useState(false)
  useLayoutEffect(() => {
    latest.current = shader
  })
  useEffect(() => {
    const element = host.current
    const surface = canvas.current
    if (element === null || surface === null) return
    const attached = attachShader(shaderStatusKey(page, node.id), element, surface, latest.current, setGranted)
    handle.current = attached
    return () => {
      attached.dispose()
      handle.current = null
    }
  }, [node.id, page])
  useEffect(() => {
    handle.current?.update(shader)
  }, [shader])
  const glass = shader.preset === "glass" || shader.preset === "liquid_glass"
  return (
    <div
      ref={host}
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
      data-fx={glass && shader.frost > 0 ? "" : undefined}
      data-shader-state={granted ? "live" : "fallback"}
      data-shader-view={node.id}
      style={{ borderRadius: "inherit", backdropFilter: glass && shader.frost > 0 ? `blur(${String(Math.round(shader.frost * 0.16))}px) saturate(1.4)` : undefined, WebkitBackdropFilter: glass && shader.frost > 0 ? `blur(${String(Math.round(shader.frost * 0.16))}px) saturate(1.4)` : undefined }}
    >
      {granted ? null : <div className="absolute inset-0" style={shaderFallback(shader)} />}
      <canvas ref={canvas} className="absolute inset-0 size-full" data-shader-canvas="" style={{ display: granted ? "block" : "none" }} />
    </div>
  )
}
