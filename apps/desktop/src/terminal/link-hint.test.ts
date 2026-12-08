import type { IBufferRange } from "@xterm/xterm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { linkHint, type LinkHintTerminal } from "./link-hint"

class FakeElement {
  className = ""
  hidden = false
  textContent: string | null = null
  style: Record<string, string> = {}
  children: FakeElement[] = []
  clientWidth = 800
  clientHeight = 400
  offsetHeight = 24
  rectWidth = 140
  rectHeight = 24
  removed = false

  append(...nodes: FakeElement[]) {
    this.children.push(...nodes)
  }

  remove() {
    this.removed = true
  }

  querySelector(selector: string): FakeElement | null {
    const name = selector.slice(1)
    for (const child of this.children) {
      if (child.className.split(/\s+/).includes(name)) return child
      const nested = child.querySelector(selector)
      if (nested !== null) return nested
    }
    return null
  }

  getBoundingClientRect() {
    return { width: this.rectWidth, height: this.rectHeight }
  }
}

function makeFakeTerm(screen: FakeElement): LinkHintTerminal {
  const root = new FakeElement()
  root.append(screen)
  return { element: root, cols: 80, rows: 20, buffer: { active: { viewportY: 0 } } }
}

function rangeAt(x: number, y: number): IBufferRange {
  return { start: { x, y }, end: { x: x + 8, y } }
}

describe("linkHint", () => {
  let screen: FakeElement

  beforeEach(() => {
    screen = new FakeElement()
    screen.className = "xterm-screen"
    vi.stubGlobal("HTMLElement", FakeElement)
    vi.stubGlobal("document", { createElement: () => new FakeElement() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function hoverBox(): FakeElement {
    const box = screen.querySelector(".xterm-hover")
    if (!box) throw new Error("missing .xterm-hover")
    return box
  }

  it("shows the action with the click hint below the link and hides it again", () => {
    const hint = linkHint(makeFakeTerm(screen))
    const box = hoverBox()
    expect(box.hidden).toBe(true)

    hint.show(rangeAt(11, 2), "Open file")
    expect(box.hidden).toBe(false)
    expect(box.children[0]?.textContent).toBe("Open file")
    expect(box.children[1]?.textContent).toMatch(/click/)
    expect(box.style.left).toBe("100px")
    expect(box.style.top).toBe("42px")

    hint.hide()
    expect(box.hidden).toBe(true)
    hint.dispose()
    expect(box.removed).toBe(true)
  })

  it("flips above the link and clamps inside the screen near the bottom-right corner", () => {
    const hint = linkHint(makeFakeTerm(screen))
    const box = hoverBox()
    box.offsetHeight = 60
    box.rectHeight = 60
    box.rectWidth = 300

    hint.show(rangeAt(75, 20), "Open in browser")

    const top = Number.parseFloat(box.style.top ?? "")
    const left = Number.parseFloat(box.style.left ?? "")
    expect(top + 60).toBeLessThanOrEqual(screen.clientHeight)
    expect(top).toBeLessThan((20 - 1) * 20)
    expect(left + 300).toBeLessThanOrEqual(screen.clientWidth)
    hint.dispose()
  })

  it("refuses a terminal without a screen", () => {
    expect(() => linkHint({ element: undefined, cols: 80, rows: 20, buffer: { active: { viewportY: 0 } } })).toThrow()
  })
})
