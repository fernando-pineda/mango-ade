import { copySelection, deleteSelection, duplicateSelection, nudge, selectAll } from "./actions"
import { editableTarget } from "./canvas"
import { armPasteFallback } from "./paste"
import { designStore, redo, select, setEditing, setTool, undo, type Tool } from "./store"
import { fitAll } from "./tool-dock"
import { absoluteRect, unionRect } from "./tree"
import { vectorKey } from "./vector-editor"
import { fitRect, zoomBy, zoomTo } from "./viewport"

const TOOL_KEYS: Record<string, Tool> = { v: "select", f: "frame", r: "rect", o: "ellipse", t: "text", c: "code", p: "pen", h: "hand" }

function fitSelection() {
  const { activePage, cache, selection } = designStore.get()
  const entry = activePage === null ? undefined : cache.get(activePage)
  if (entry === undefined) return
  fitRect(unionRect(selection.flatMap((id) => absoluteRect(entry.index, id) ?? [])))
}

function escape() {
  setEditing(null)
  if (designStore.get().tool !== "select") setTool("select")
  else select([])
}

function editText(): boolean {
  const { activePage, cache, selection } = designStore.get()
  const node = activePage === null ? undefined : cache.get(activePage)?.index.byId.get(selection[0] ?? "")
  if (node?.kind !== "text" || node.locked) return false
  setEditing(node.id)
  return true
}

const MOD_KEYS: Record<string, (shift: boolean) => void> = {
  z: (shift) => {
    if (shift) redo()
    else undo()
  },
  y: redo,
  c: copySelection,
  d: duplicateSelection,
  a: selectAll,
  "=": () => {
    zoomBy(1.25)
  },
  "+": () => {
    zoomBy(1.25)
  },
  "-": () => {
    zoomBy(1 / 1.25)
  },
  "0": () => {
    zoomTo(1)
  },
}

const ARROWS: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }

export function designKey(event: KeyboardEvent): boolean {
  if (editableTarget(event.target) || document.querySelector("[data-slot=modal], [data-design-preview]") !== null) return false
  const key = event.key.toLowerCase()
  if (!event.metaKey && !event.ctrlKey && vectorKey(event)) return true
  if ((event.metaKey || event.ctrlKey) && key === "v" && !event.shiftKey && !event.altKey) {
    armPasteFallback()
    return false
  }
  if (event.metaKey || event.ctrlKey) {
    const action = MOD_KEYS[key]
    if (action === undefined) return false
    action(event.shiftKey)
    return true
  }
  if (event.altKey) return false
  if (event.shiftKey && event.code === "Digit1") {
    fitAll()
    return true
  }
  if (event.shiftKey && event.code === "Digit2") {
    fitSelection()
    return true
  }
  if (key === "delete" || key === "backspace") {
    deleteSelection()
    return true
  }
  if (key === "escape") {
    escape()
    return true
  }
  if (key === "enter") return editText()
  const arrow = ARROWS[key]
  if (arrow !== undefined) {
    const step = event.shiftKey ? 10 : 1
    nudge(arrow[0] * step, arrow[1] * step)
    return true
  }
  const tool = TOOL_KEYS[key]
  if (tool === undefined || event.shiftKey) return false
  setTool(tool)
  return true
}
