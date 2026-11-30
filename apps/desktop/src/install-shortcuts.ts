import { splitFocused } from "@/actions"
import { IS_MAC } from "@/lib/platform"
import { TERMINALS, tabsOf } from "@/layout/tabs"
import { actionOn, type Action, type Surface } from "@/shortcuts"
import { controlStore } from "@/state/display-control"
import { hasDisplay } from "@/state/places"
import { viewStore } from "@/state/view"
import { moveFocus, toggleZoom, workspaceStore } from "@/state/workspace"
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

function surface(): Surface {
  if (controlStore.get()) return "control"
  const view = viewStore.get()
  if (view === "desktop") return "display"
  if (view !== "terminals") return "terminals"
  const { active, tabs } = workspaceStore.get()
  if (active === null) return "terminals"
  return tabsOf(tabs[active], active, hasDisplay).active === TERMINALS ? "terminals" : "display"
}

export function installShortcuts(openPalette: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const action = actionOn(surface(), event, IS_MAC)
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
