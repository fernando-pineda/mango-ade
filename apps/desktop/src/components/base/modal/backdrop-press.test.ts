import { describe, expect, it } from "vitest"

import { createBackdropPress, OUTSIDE_PRESS, type PressStart } from "./backdrop-press"

const viewport = new EventTarget()
const popover = new EventTarget()

const click = { type: "click", detail: 1 }
const virtualClick = { type: "click", detail: 0 }

const onBackdrop: PressStart = { target: viewport, currentTarget: viewport }
const inPortaledPopover: PressStart = { target: popover, currentTarget: viewport }

describe("createBackdropPress", () => {
  it("allows an outside press that started on the backdrop", () => {
    const press = createBackdropPress()
    press.start(onBackdrop)
    expect(press.allows(OUTSIDE_PRESS, click)).toBe(true)
  })

  it("blocks the outside press that ends a drag started in a portaled overlay", () => {
    const press = createBackdropPress()
    press.start(inPortaledPopover)
    expect(press.allows(OUTSIDE_PRESS, click)).toBe(false)
  })

  it("only blocks the click that ends that drag", () => {
    const press = createBackdropPress()
    press.start(inPortaledPopover)
    press.allows(OUTSIDE_PRESS, click)
    expect(press.allows(OUTSIDE_PRESS, click)).toBe(true)
  })

  it("lets a later backdrop press dismiss after a popover press", () => {
    const press = createBackdropPress()
    press.start(inPortaledPopover)
    press.start(onBackdrop)
    expect(press.allows(OUTSIDE_PRESS, click)).toBe(true)
  })

  it("allows an outside press with no recorded pointer press", () => {
    expect(createBackdropPress().allows(OUTSIDE_PRESS, click)).toBe(true)
  })

  it("allows a press-less click on the backdrop after a press inside an overlay", () => {
    const press = createBackdropPress()
    press.start(inPortaledPopover)
    expect(press.allows(OUTSIDE_PRESS, virtualClick)).toBe(true)
  })

  it.each(["escape-key", "close-press", "trigger-press"])("never blocks %s", (reason) => {
    const press = createBackdropPress()
    press.start(inPortaledPopover)
    expect(press.allows(reason, click)).toBe(true)
    expect(press.allows(OUTSIDE_PRESS, click)).toBe(false)
  })
})
