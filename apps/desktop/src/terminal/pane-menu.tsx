import { ContextMenu } from "@base-ui/react/context-menu"
import type { ReactNode } from "react"

import { splitFocused } from "@/actions"
import { closePane, focusPane, toggleZoom } from "@/state/workspace"

const ITEM =
  "flex cursor-default items-center rounded-sm px-2 py-1 outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-40"

function report(error: unknown) {
  console.error(error)
}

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
    <ContextMenu.Root
      onOpenChange={(open) => {
        if (open) focusPane(paneId)
      }}
    >
      <ContextMenu.Trigger className="size-full">{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50">
          <ContextMenu.Popup className="min-w-40 rounded-md border bg-popover p-1 text-popover-foreground shadow-lg">
            <ContextMenu.Item className={ITEM} onClick={() => void splitFocused("right").catch(report)}>
              Split right
            </ContextMenu.Item>
            <ContextMenu.Item className={ITEM} onClick={() => void splitFocused("down").catch(report)}>
              Split down
            </ContextMenu.Item>
            <ContextMenu.Item className={ITEM} disabled={lastPane && !zoomed} onClick={toggleZoom}>
              {zoomed ? "Unzoom" : "Zoom"}
            </ContextMenu.Item>
            <ContextMenu.Item className={ITEM} disabled={lastPane} onClick={() => {
                closePane(paneId)
              }}>
              Close pane
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
