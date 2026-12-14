import { RiAddLine, RiFullscreenLine, RiSubtractLine, type RemixiconComponentType } from "@remixicon/react"

import { useEffect, useRef } from "react"

import { cx } from "@/utils/cx"

import { RiCheckboxBlankCircleLine, RiCodeSSlashLine, RiCursorLine, RiFocus3Line, RiHand, RiPenNibLine, RiRectangleLine, RiText } from "./icons"
import { designStore, setTool, type Tool } from "./store"
import { unionRect } from "./tree"
import { cameraStore, fitRect, zoomBy } from "./viewport"

export const TOOLS: readonly { tool: Tool; label: string; key: string; icon: RemixiconComponentType }[] = [
  { tool: "select", label: "Select", key: "V", icon: RiCursorLine },
  { tool: "frame", label: "Frame", key: "F", icon: RiFocus3Line },
  { tool: "rect", label: "Rectangle", key: "R", icon: RiRectangleLine },
  { tool: "ellipse", label: "Ellipse", key: "O", icon: RiCheckboxBlankCircleLine },
  { tool: "text", label: "Text", key: "T", icon: RiText },
  { tool: "code", label: "Code", key: "C", icon: RiCodeSSlashLine },
  { tool: "pen", label: "Pen", key: "P", icon: RiPenNibLine },
  { tool: "hand", label: "Hand", key: "H", icon: RiHand },
]

const ICON = "flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors duration-150 motion-reduce:transition-none outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"

export function fitAll() {
  fitRect(unionRect(designStore.get().pages.flatMap((page) => (page.bounds === null ? [] : [page.bounds]))))
}

function zoomText(): string {
  return `${String(Math.round(cameraStore.get().zoom * 100))}%`
}

export function ZoomLabel({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let shown = ""
    const paint = () => {
      const text = zoomText()
      if (text === shown || ref.current === null) return
      shown = text
      ref.current.textContent = text
    }
    paint()
    return cameraStore.subscribe(paint)
  }, [])
  return (
    <span ref={ref} className={cx("tabular-nums", className)} data-zoom-label="">
      {zoomText()}
    </span>
  )
}

export function ToolDock() {
  const tool = designStore.use((state) => state.tool)
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
      <div className="pointer-events-auto flex items-center gap-0.5 rounded-2xl border border-separator-border bg-background-primary-default p-1 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.18)]" data-design-dock="" role="toolbar" aria-label="Design tools">
        {TOOLS.map((item) => {
          const Icon = item.icon
          const active = item.tool === tool
          return (
            <button
              key={item.tool}
              aria-label={`${item.label} (${item.key})`}
              aria-pressed={active}
              className={cx(ICON, active ? "bg-accent-500 text-white" : "text-foreground-icon-secondary hover:bg-background-tertiary-default hover:text-foreground-icon-primary")}
              data-tool={item.tool}
              title={`${item.label} (${item.key})`}
              type="button"
              onClick={() => {
                setTool(item.tool)
              }}
            >
              <Icon aria-hidden size={18} />
            </button>
          )
        })}
        <span aria-hidden className="mx-1 h-6 w-px bg-separator-border" />
        <button aria-label="Zoom out" className={cx(ICON, "text-foreground-icon-secondary hover:bg-background-tertiary-default")} title="Zoom out (Ctrl -)" type="button" onClick={() => {
          zoomBy(1 / 1.25)
        }}>
          <RiSubtractLine aria-hidden size={16} />
        </button>
        <ZoomLabel className="w-12 text-center text-caption-1-medium text-text-secondary" />
        <button aria-label="Zoom in" className={cx(ICON, "text-foreground-icon-secondary hover:bg-background-tertiary-default")} title="Zoom in (Ctrl +)" type="button" onClick={() => {
          zoomBy(1.25)
        }}>
          <RiAddLine aria-hidden size={16} />
        </button>
        <button aria-label="Fit to screen" className={cx(ICON, "text-foreground-icon-secondary hover:bg-background-tertiary-default")} title="Fit to screen (Shift 1)" type="button" onClick={fitAll}>
          <RiFullscreenLine aria-hidden size={16} />
        </button>
      </div>
    </div>
  )
}
