import { useRef } from "react"

import { clampRatio, type Divider } from "@/layout/tree"
import { resizeSplit } from "@/state/workspace"

import "./terminal.css"

export function percent(value: number): string {
  return `${String(value * 100)}%`
}

export function SplitHandle({ divider }: { divider: Divider }) {
  const handle = useRef<HTMLDivElement>(null)
  const { area, axis, ratio, splitId } = divider
  const row = axis === "row"
  const position = row
    ? { left: percent(area.x + area.width * ratio), top: percent(area.y), height: percent(area.height) }
    : { top: percent(area.y + area.height * ratio), left: percent(area.x), width: percent(area.width) }

  const ratioAt = (event: React.PointerEvent) => {
    const parent = handle.current?.parentElement
    if (!parent) return ratio
    const bounds = parent.getBoundingClientRect()
    const along = row
      ? (event.clientX - bounds.left) / bounds.width - area.x
      : (event.clientY - bounds.top) / bounds.height - area.y
    return clampRatio(along / (row ? area.width : area.height))
  }

  return (
    <div
      ref={handle}
      className="split-handle"
      data-axis={axis}
      data-split={splitId}
      style={position}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeSplit(splitId, ratioAt(event))
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
    />
  )
}
