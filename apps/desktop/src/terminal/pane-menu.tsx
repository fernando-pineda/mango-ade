import type { ReactNode } from "react"

import { splitFocused } from "@/actions"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { report } from "@/lib/report"
import { closePane, focusPane, toggleZoom } from "@/state/workspace"

export function PaneMenu({
  paneId,
  zoomed,
  lastPane,
  children,
}: {
  paneId: string
  zoomed: boolean
  lastPane: boolean
  children: ReactNode
}) {
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) focusPane(paneId)
      }}
    >
      <ContextMenuTrigger className="size-full select-auto">{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => void splitFocused("right").catch(report)}>Split right</ContextMenuItem>
        <ContextMenuItem onClick={() => void splitFocused("down").catch(report)}>Split down</ContextMenuItem>
        <ContextMenuItem disabled={lastPane && !zoomed} onClick={toggleZoom}>
          {zoomed ? "Unzoom" : "Zoom"}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={lastPane}
          onClick={() => {
            closePane(paneId)
          }}
        >
          Close pane
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
