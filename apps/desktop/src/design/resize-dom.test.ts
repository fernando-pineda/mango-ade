import { describe, expect, it } from "vitest"

import { HANDLES, resize, round, type Handle } from "./geometry"
import { beginResizeDom, labelWidth, labelTransform, paintResizeDom, restoreResizeDom, syncResizeDom } from "./resize-dom"
import type { Rect } from "./types"

type Style = { width: string; height: string; left: string; top: string; transform: string }

const blank = (): Style => ({ width: "", height: "", left: "", top: "", transform: "" })

function nodeProps(rect: Rect, flex: boolean): Partial<Style> {
  return flex ? { width: `${String(rect.width)}px`, height: `${String(rect.height)}px` } : { left: `${String(rect.x)}px`, top: `${String(rect.y)}px`, width: `${String(rect.width)}px`, height: `${String(rect.height)}px` }
}

function labelProps(rect: Rect): Partial<Style> {
  return { transform: labelTransform(rect.x, rect.y), width: labelWidth(rect.width) }
}

function mirror(style: Style, previous: Partial<Style>, next: Partial<Style>) {
  for (const key of Object.keys(next) as (keyof Style)[]) if (previous[key] !== next[key]) style[key] = next[key] as string
}

function scene(rect: Rect, { flex = false, labelled = true }: { flex?: boolean; labelled?: boolean } = {}) {
  const element = { style: blank() }
  const label = { style: blank() }
  let current = rect
  mirror(element.style, {}, nodeProps(rect, flex))
  mirror(label.style, {}, labelProps(rect))
  const drag = (handle: Handle, dx: number, dy: number, keepRatio = false) => {
    const dom = beginResizeDom(element, labelled ? label : null, flex)
    const next = resize(current, handle, dx, dy, keepRatio)
    const rounded = { x: round(next.x), y: round(next.y), width: round(next.width), height: round(next.height) }
    paintResizeDom(dom, rounded)
    restoreResizeDom(dom)
    const previous = current
    current = rounded
    mirror(element.style, nodeProps(previous, flex), nodeProps(rounded, flex))
    mirror(label.style, labelProps(previous), labelProps(rounded))
  }
  const click = () => {
    restoreResizeDom(beginResizeDom(element, labelled ? label : null, flex))
  }
  return { element, label, drag, click, rect: () => current }
}

const frame: Rect = { x: 8.19, y: -314.08, width: 1520.5, height: 1140.36 }

describe("frame resize DOM", () => {
  it.each(HANDLES)("keeps the node and its label at the committed rect after a %s drag", (handle) => {
    const view = scene(frame)
    view.drag(handle, 40, -25)
    const rect = view.rect()
    expect(view.element.style).toMatchObject({ left: `${String(rect.x)}px`, top: `${String(rect.y)}px`, width: `${String(rect.width)}px`, height: `${String(rect.height)}px` })
    expect(view.label.style.transform).toBe(labelTransform(rect.x, rect.y))
    expect(view.label.style.width).toBe(labelWidth(rect.width))
  })

  it("keeps a negative y after a north drag followed by east, south-east and south drags", () => {
    const view = scene(frame)
    view.drag("n", 0, -120)
    expect(view.rect().y).toBeCloseTo(-434.08)
    for (const handle of ["e", "se", "s"] as const) {
      view.drag(handle, 30, 30)
      const rect = view.rect()
      expect(view.element.style.left).toBe(`${String(rect.x)}px`)
      expect(view.element.style.top).toBe(`${String(rect.y)}px`)
      expect(view.element.style.width).toBe(`${String(rect.width)}px`)
      expect(view.element.style.height).toBe(`${String(rect.height)}px`)
      expect(view.label.style.transform).toBe(labelTransform(rect.x, rect.y))
    }
    expect(view.rect().y).toBeCloseTo(-434.08)
  })

  it("leaves every inline style intact when a handle is clicked without moving", () => {
    const view = scene(frame)
    const before = { element: { ...view.element.style }, label: { ...view.label.style } }
    view.click()
    view.click()
    expect({ element: view.element.style, label: view.label.style }).toEqual(before)
  })

  it.each([
    ["e", "height"],
    ["w", "height"],
    ["n", "width"],
    ["s", "width"],
  ] as const)("keeps the untouched axis after a single-axis %s drag", (handle, kept) => {
    const view = scene(frame)
    view.drag(handle, 15, 15)
    expect(view.element.style[kept]).toBe(`${String(frame[kept])}px`)
    expect(view.element.style.left).toBe(`${String(view.rect().x)}px`)
    expect(view.element.style.top).toBe(`${String(view.rect().y)}px`)
  })

  it("tracks the label while dragging from every handle", () => {
    for (const handle of HANDLES) {
      const element = { style: blank() }
      const label = { style: blank() }
      const dom = beginResizeDom(element, label, false)
      const next = resize(frame, handle, 60, -45, false)
      paintResizeDom(dom, next)
      expect(label.style.transform).toBe(labelTransform(next.x, next.y))
      expect(label.style.width).toBe(labelWidth(next.width))
      expect(element.style.left).toBe(`${String(next.x)}px`)
      expect(element.style.top).toBe(`${String(next.y)}px`)
    }
  })

  it("restores the pre-gesture inline styles when the gesture ends without a commit", () => {
    const element = { style: { ...blank(), ...nodeProps(frame, false) } }
    const label = { style: { ...blank(), ...labelProps(frame) } }
    const before = { element: { ...element.style }, label: { ...label.style } }
    const dom = beginResizeDom(element, label, false)
    paintResizeDom(dom, resize(frame, "nw", 200, 200, false))
    restoreResizeDom(dom)
    expect({ element: element.style, label: label.style }).toEqual(before)
  })

  it("paints only width and height for auto-layout children and never touches their left and top", () => {
    const view = scene(frame, { flex: true, labelled: false })
    const before = { left: view.element.style.left, top: view.element.style.top }
    view.drag("nw", -30, -30)
    view.drag("e", 20, 0)
    expect({ left: view.element.style.left, top: view.element.style.top }).toEqual(before)
    expect(view.element.style.width).toBe(`${String(view.rect().width)}px`)
    expect(view.element.style.height).toBe(`${String(view.rect().height)}px`)
  })

  it("keeps a grid slot without an inline width unchanged after a commit", () => {
    const element = { style: { ...blank(), height: "50px" } }
    const dom = beginResizeDom(element, null, true)
    paintResizeDom(dom, { x: 0, y: 0, width: 200, height: 80 })
    restoreResizeDom(dom)
    expect(element.style).toEqual({ ...blank(), height: "50px" })
  })

  it("keeps the aspect ratio painting consistent with the committed rect for corner handles", () => {
    const view = scene(frame)
    view.drag("nw", -80, -10, true)
    const rect = view.rect()
    expect(view.element.style.top).toBe(`${String(rect.y)}px`)
    expect(view.label.style.transform).toBe(labelTransform(rect.x, rect.y))
  })

  it("keeps painting the drag and restores the newest React values when a store update lands mid-gesture", () => {
    const element = { style: blank() }
    const label = { style: blank() }
    Object.assign(element.style, nodeProps(frame, false))
    Object.assign(label.style, labelProps(frame))
    const dom = beginResizeDom(element, label, false)
    const dragged = { x: 8, y: -400, width: 1600, height: 1200 }
    paintResizeDom(dom, dragged)
    const acked = { ...frame, x: 20, width: 1500 }
    element.style.left = "20px"
    element.style.width = "1500px"
    label.style.transform = labelTransform(acked.x, acked.y)
    syncResizeDom(dom)
    expect(element.style).toMatchObject({ left: "8px", top: "-400px", width: "1600px", height: "1200px" })
    expect(label.style.transform).toBe(labelTransform(dragged.x, dragged.y))
    syncResizeDom(dom)
    restoreResizeDom(dom)
    expect(element.style).toMatchObject({ left: "20px", top: `${String(frame.y)}px`, width: "1500px", height: `${String(frame.height)}px` })
    expect(label.style.transform).toBe(labelTransform(acked.x, acked.y))
  })

  it("puts the frame label above the top resize handles", () => {
    expect(labelTransform(0, 0)).toContain("translateY(calc(-100% - 6px))")
  })
})
