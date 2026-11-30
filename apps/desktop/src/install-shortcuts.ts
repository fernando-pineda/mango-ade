import { splitFocused } from "@/actions"
import { IS_MAC } from "@/lib/platform"
import { actionFor, type Action } from "@/shortcuts"
import { moveFocus, toggleZoom } from "@/state/workspace"
import { report } from "@/lib/report"
import { changeAppZoom } from "@/shell/app-zoom"

function perform(action: Action, openPalette: () => void) {
  switch (action.kind) {
    case "palette":
      openPalette()
      return
    case "split":
      splitFocused(action.edge).catch(report)
      return
    case "focus":
      moveFocus(action.direction)
      return
    case "zoom":
      toggleZoom()
      return
    case "appZoom":
      changeAppZoom(action.change)
      return
  }
}

export function installShortcuts(openPalette: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const action = actionFor(event, IS_MAC)
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    perform(action, openPalette)
  }
  window.addEventListener("keydown", onKeyDown, { capture: true })
  return () => {
    window.removeEventListener("keydown", onKeyDown, { capture: true })
  }
}
