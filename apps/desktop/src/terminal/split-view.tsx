import { useRef } from "react"

import { clampRatio, type Divider } from "@/layout/tree"
import { cx } from "@/utils/cx"
import { resizeSplit } from "@/state/workspace"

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
      data-split={splitId}
      className={cx(
        "absolute z-20 -translate-x-1/2 -translate-y-0 touch-none bg-transparent hover:bg-accent-500/40",
        row ? "w-1.5 cursor-col-resize" : "h-1.5 -translate-x-0 -translate-y-1/2 cursor-row-resize",
      )}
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
