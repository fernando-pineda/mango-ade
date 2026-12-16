// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

import { boardColumns } from "./board"
import { placedTask } from "./fixtures"
import { KanbanBoard } from "./kanban-board"
import { taskFilterStore } from "./store"

function pointer(type: string, pointerType: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.defineProperty(event, "pointerType", { value: pointerType })
  return event
}

describe("Kanban drag by pointer type", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.elementFromPoint = () => null
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    const tasks = [placedTask("host", "vps", 1)]
    const filter = taskFilterStore.get()
    act(() => {
      root.render(
        <KanbanBoard
          agents={[]}
          columns={boardColumns(tasks, filter)}
          filter={filter}
          sessions={new Map()}
          tasks={tasks}
          onAddTask={() => {}}
          onMoveTask={() => {}}
          onOpenTask={() => {}}
          onOpenWorker={() => {}}
        />,
      )
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })

  const drag = (pointerType: string) => {
    const card = host.querySelector<HTMLElement>('[data-task-id="1"]')
    act(() => {
      card?.dispatchEvent(pointer("pointerdown", pointerType, 10, 10))
      window.dispatchEvent(pointer("pointermove", pointerType, 10, 120))
    })
    const className = host.querySelector<HTMLElement>('[data-task-id="1"]')?.className ?? ""
    act(() => {
      window.dispatchEvent(pointer("pointerup", pointerType, 10, 120))
    })
    return className
  }

  it("leaves a touch on a card to scrolling, so the card is not picked up", () => {
    expect(drag("touch")).not.toContain("opacity-40")
  })

  it("still drags with a mouse, trackpad or stylus", () => {
    expect(drag("mouse")).toContain("opacity-40")
  })
})
