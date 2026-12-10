import type { Direction } from "@/layout/tree"
import { cx } from "@/utils/cx"

const EDGES: readonly { edge: Direction; className: string }[] = [
  { edge: "left", className: "inset-y-0 left-0 w-1/4" },
  { edge: "right", className: "inset-y-0 right-0 w-1/4" },
  { edge: "up", className: "inset-x-1/4 top-0 h-1/3" },
  { edge: "down", className: "inset-x-1/4 bottom-0 h-1/3" },
]

export function PaneDropZone({ paneId }: { paneId: string }) {
  return (
    <div className="absolute inset-0 z-10">
      {EDGES.map(({ edge, className }) => (
        <div
          key={edge}
          className={cx("absolute rounded-sm transition-colors hover:bg-accent-500/25", className)}
          data-drop-edge={edge}
          data-drop-pane={paneId}
        />
      ))}
    </div>
  )
}
