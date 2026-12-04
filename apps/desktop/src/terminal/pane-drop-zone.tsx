import type { Direction } from "@/layout/tree"

import "./terminal.css"

const EDGES: readonly Direction[] = ["left", "right", "up", "down"]

export function PaneDropZone({ paneId }: { paneId: string }) {
  return (
    <div className="pane-drop-zones">
      {EDGES.map((edge) => (
        <div key={edge} className="pane-drop-zone" data-drop-edge={edge} data-drop-pane={paneId} />
      ))}
    </div>
  )
}
