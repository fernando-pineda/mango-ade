import type { ReactNode } from "react"

import { splitFocused } from "@/actions"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { report } from "@/lib/report"
import { hasDisplay } from "@/layout/tabs"
import { timelineStore } from "@/notifications/targets"
import type { SessionKey } from "@/state/places"
import { closePane, focusPane, openTab, toggleZoom } from "@/state/workspace"

export function PaneMenu({
  agentKey,
  session,
  paneId,
  zoomed,
  lastPane,
  children,
}: {
  agentKey: SessionKey
  session: SessionKey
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
        {hasDisplay(session) ? (
          <>
            <ContextMenuItem
              onClick={() => {
                openTab(agentKey, { kind: "display", session })
              }}
            >
              View display
            </ContextMenuItem>
            <ContextMenuItem
              onClick={() => {
                openTab(agentKey, { kind: "browser", session })
              }}
            >
              Open browser
            </ContextMenuItem>
          </>
        ) : null}
        <ContextMenuItem
          onClick={() => {
            timelineStore.set(session)
          }}
        >
          Timeline
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
