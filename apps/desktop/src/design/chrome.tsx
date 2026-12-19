import { RiAddLine, RiChat3Line, RiCloseLine, RiCursorLine, RiDownload2Line, RiFullscreenLine, RiSendPlaneLine, RiSubtractLine } from "@remixicon/react"
import { useEffect, useRef, useState } from "react"

import { MAX_SCALE, MIN_SCALE, type Camera } from "./camera"
import { useAuthor } from "./agent"
import { Composer } from "./comments"
import { pendingUpdates, sendUpdates } from "./deliver"
import { exportFrames } from "./export"
import { clearError, clearSelection, designStore, notify, setMode, startBulk } from "./store"
import type { Theme } from "./types"
import type { View } from "./view"

export function useCameraScale(camera: Camera): number {
  const [scale, setScale] = useState(camera.cam.scale)
  useEffect(() => {
    let frame = 0
    const stop = camera.subscribe((cam) => {
      if (frame === 0) frame = requestAnimationFrame(() => {
        frame = 0
        setScale(cam.scale)
      })
    })
    return () => {
      stop()
      cancelAnimationFrame(frame)
    }
  }, [camera])
  return scale
}

export function ZoomControls({ camera }: { camera: Camera }) {
  const scale = useCameraScale(camera)
  return (
    <div className="ujr-chrome ujr-zoom" data-ujr-ui="" data-zoom-controls="">
      <div className="ujr-surface">
        <button aria-label="Zoom out" className="ujr-control" disabled={scale <= MIN_SCALE + 0.001} type="button" onClick={() => {
          camera.zoomStep(-1)
        }}>
          <RiSubtractLine aria-hidden size={14} />
        </button>
        <button
          aria-label="Zoom to 100%"
          className="ujr-control ujr-zoom-value"
          type="button"
          onClick={() => {
            camera.resetZoom()
          }}
        >
          {Math.round(scale * 100)}%
        </button>
        <button aria-label="Zoom in" className="ujr-control" disabled={scale >= MAX_SCALE - 0.001} type="button" onClick={() => {
          camera.zoomStep(1)
        }}>
          <RiAddLine aria-hidden size={14} />
        </button>
      </div>
      <button aria-label="Fit to screen" className="ujr-surface ujr-control" data-fit="" style={{ width: 36, borderRadius: 16 }} type="button" onClick={() => {
        camera.fit()
      }}>
        <RiFullscreenLine aria-hidden size={15} />
      </button>
    </div>
  )
}

export function Minimap({ camera, view, theme, hidden }: { camera: Camera; view: View; theme: Theme; hidden: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const geometry = useRef({ scale: 1, ox: 0, oy: 0 })
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext("2d") ?? null
    if (element === null || context === null) return
    let frame = 0
    const draw = () => {
      frame = 0
      const width = element.clientWidth || 144
      const height = element.clientHeight || 80
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      if (element.width !== Math.round(width * dpr)) element.width = Math.round(width * dpr)
      if (element.height !== Math.round(height * dpr)) element.height = Math.round(height * dpr)
      const scale = Math.min((width - 12) / Math.max(1, view.width), (height - 12) / Math.max(1, view.height))
      const ox = (width - view.width * scale) / 2
      const oy = (height - view.height * scale) / 2
      geometry.current = { scale, ox, oy }
      const dark = theme === "dark"
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      for (const region of view.regions) {
        context.fillStyle = dark ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.025)"
        context.beginPath()
        context.roundRect(ox + region.rect.x * scale, oy + region.rect.y * scale, Math.max(4, region.rect.width * scale), Math.max(4, region.rect.height * scale), 3)
        context.fill()
      }
      context.strokeStyle = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)"
      context.lineWidth = 0.75
      context.beginPath()
      for (const edge of view.edges) {
        edge.points.forEach(([x, y], index) => {
          if (index === 0) context.moveTo(ox + x * scale, oy + y * scale)
          else context.lineTo(ox + x * scale, oy + y * scale)
        })
      }
      context.stroke()
      for (const node of view.nodes) {
        context.fillStyle = node.kind === "screen" ? (dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.11)") : dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)"
        context.beginPath()
        context.roundRect(ox + node.x * scale, oy + node.y * scale, Math.max(2, node.width * scale), Math.max(2, node.height * scale), 2)
        context.fill()
      }
      const cam = camera.cam
      context.fillStyle = dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.03)"
      context.strokeStyle = dark ? "rgba(255,255,255,0.24)" : "rgba(0,0,0,0.18)"
      context.beginPath()
      context.roundRect(
        Math.round((-cam.x / cam.scale) * scale + ox) + 0.5,
        Math.round((-cam.y / cam.scale) * scale + oy) + 0.5,
        Math.max(6, Math.round((camera.viewport.width / cam.scale) * scale)),
        Math.max(6, Math.round((camera.viewport.height / cam.scale) * scale)),
        3.5,
      )
      context.fill()
      context.stroke()
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(draw)
    }
    schedule()
    const stop = camera.subscribe(schedule)
    return () => {
      stop()
      cancelAnimationFrame(frame)
    }
  }, [camera, view, theme])
  const panTo = (clientX: number, clientY: number) => {
    const element = canvas.current
    if (element === null) return
    const rect = element.getBoundingClientRect()
    const { scale, ox, oy } = geometry.current
    camera.centerOn((clientX - rect.left - ox) / scale, (clientY - rect.top - oy) / scale)
  }
  return (
    <div
      aria-label="Minimap"
      className={`ujr-chrome ujr-minimap${hidden ? " is-hidden" : ""}`}
      data-minimap=""
      data-ujr-ui=""
      role="img"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        panTo(event.clientX, event.clientY)
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) panTo(event.clientX, event.clientY)
      }}
    >
      <canvas ref={canvas} />
    </div>
  )
}

export function Dock({ theme }: { theme: Theme }) {
  const mode = designStore.use((state) => state.mode)
  const selection = designStore.use((state) => state.selection)
  const draft = designStore.use((state) => state.draft)
  const busy = designStore.use((state) => state.busy)
  const comments = designStore.use((state) => state.comments)
  const author = useAuthor()
  const pending = pendingUpdates(comments)
  const bulk = draft?.kind === "bulk" ? draft : null
  return (
    <div className="ujr-chrome ujr-dock" data-dock="" data-ujr-ui="">
      {bulk !== null ? (
        <div className="ujr-bulk">
          <Composer label={`${String(bulk.nodeIds.length)} frames`} pin={null} targets={bulk.nodeIds} theme={theme} />
        </div>
      ) : selection.length > 0 ? (
        <div className="ujr-actionbar" data-selection-bar="">
          <span>{selection.length} selected</span>
          <button className="ujr-control" data-bulk-comment="" disabled={busy} type="button" onClick={startBulk}>
            <RiChat3Line aria-hidden size={14} />
            Comment on {selection.length} {selection.length === 1 ? "frame" : "frames"}
          </button>
          <button
            className="ujr-control"
            data-export-png=""
            disabled={busy}
            type="button"
            onClick={() => {
              void exportFrames(selection, theme)
            }}
          >
            <RiDownload2Line aria-hidden size={14} />
            Export PNG
          </button>
          <button aria-label="Clear selection" className="ujr-control is-icon" data-clear-selection="" title="Clear selection (Esc)" type="button" onClick={clearSelection}>
            <RiCloseLine aria-hidden size={14} />
          </button>
        </div>
      ) : null}
      <div aria-label="Canvas tools" className="ujr-tools" role="toolbar">
        <button aria-pressed={mode === "comment"} className="ujr-tool" data-tool="comment" title="Comment (C)" type="button" onClick={() => {
          setMode("comment")
        }}>
          <RiChat3Line aria-hidden size={16} />
          Comment
          <kbd>C</kbd>
        </button>
        <button aria-pressed={mode === "select"} className="ujr-tool" data-tool="select" title="Select frames (V)" type="button" onClick={() => {
          setMode("select")
        }}>
          <RiCursorLine aria-hidden size={16} />
          Select frames
          <kbd>V</kbd>
        </button>
        <button
          className={`ujr-tool${pending.length > 0 ? " is-primary" : ""}`}
          data-pending={pending.length}
          data-tool="send"
          disabled={pending.length === 0 || busy}
          title="Send updates to the agent"
          type="button"
          onClick={() => {
            void sendUpdates(pending, theme, author?.bot.id ?? null, author?.bot.spec.name ?? null)
          }}
        >
          <RiSendPlaneLine aria-hidden size={16} />
          Send updates
          {pending.length > 0 ? <span className="ujr-badge">{pending.length}</span> : null}
        </button>
      </div>
    </div>
  )
}

export function Toast() {
  const error = designStore.use((state) => state.error)
  const notice = designStore.use((state) => state.notice)
  const text = error ?? notice
  useEffect(() => {
    if (text === null) return
    const timer = window.setTimeout(() => {
      if (error !== null) clearError()
      else notify(null)
    }, error === null ? 3200 : 6000)
    return () => {
      clearTimeout(timer)
    }
  }, [text, error])
  if (text === null) return null
  return (
    <div className={`ujr-chrome ujr-toast${error === null ? "" : " is-error"}`} data-design-toast="" role={error === null ? "status" : "alert"}>
      {text}
    </div>
  )
}
