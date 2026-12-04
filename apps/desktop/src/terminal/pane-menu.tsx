import type { ReactNode } from "react"
import { ContextMenu, type DropdownMenuEntry } from "rift-ds"

import { splitFocused } from "@/actions"
import { report } from "@/lib/report"
import { timelineStore } from "@/notifications/targets"
import { hasDisplay, type SessionKey } from "@/state/places"
import { closePane, focusPane, openTab, toggleZoom } from "@/state/workspace"

import "./terminal.css"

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
  const items: DropdownMenuEntry[] = [
    { label: "Split right", icon: "splitscreen_right", onClick: () => void splitFocused("right").catch(report) },
    { label: "Split down", icon: "splitscreen_bottom", onClick: () => void splitFocused("down").catch(report) },
    { label: zoomed ? "Unzoom" : "Zoom", icon: zoomed ? "zoom_in_map" : "zoom_out_map", disabled: lastPane && !zoomed, onClick: toggleZoom },
    {
      label: "Close pane",
      icon: "close",
      disabled: lastPane,
      onClick: () => {
        closePane(paneId)
      },
    },
    ...(hasDisplay(session)
      ? [
          {
            label: "Open browser",
            icon: "language",
            onClick: () => {
              openTab(agentKey, { kind: "browser", session })
            },
          },
        ]
      : []),
    {
      label: "Timeline",
      icon: "timeline",
      onClick: () => {
        timelineStore.set(session)
      },
    },
  ]
  return (
    <ContextMenu
      aria-label="Pane actions"
      className="terminal-pane-menu"
      items={items}
      size="compact"
      onContextMenu={() => {
        focusPane(paneId)
      }}
    >
      {children}
    </ContextMenu>
  )
}
