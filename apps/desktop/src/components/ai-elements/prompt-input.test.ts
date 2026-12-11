import { describe, expect, it } from "vitest"

import { fitTextareaHeight } from "./prompt-input"

function fakes(contentHeight: number) {
  const writes: string[] = []
  const recorded = <Key extends string>(name: Key, initial: string) => {
    let value = initial
    return {
      get [name]() {
        return value
      },
      set [name](next: string) {
        writes.push(`${name}=${next}`)
        value = next
      },
    } as Record<Key, string>
  }
  const body = { style: recorded("minHeight", "") }
  const textarea = {
    style: recorded("height", "192px"),
    get scrollHeight() {
      writes.push("measure")
      return contentHeight
    },
    parentElement: body as { style: Pick<CSSStyleDeclaration, "minHeight"> } | null,
  }
  return { textarea, body, writes }
}

describe("fitTextareaHeight", () => {
  it("keeps the composer at its previous height while measuring so the transcript never sees a shrink", () => {
    const { textarea, body, writes } = fakes(120)
    fitTextareaHeight(textarea, 192, 230)
    expect(writes).toEqual(["minHeight=230px", "height=auto", "measure", "height=120px", "minHeight="])
    expect(textarea.style.height).toBe("120px")
    expect(body.style.minHeight).toBe("")
  })

  it("caps the height at the limit", () => {
    const { textarea } = fakes(900)
    fitTextareaHeight(textarea, 192, 0)
    expect(textarea.style.height).toBe("192px")
  })

  it("fits without a parent", () => {
    const { textarea, writes } = fakes(60)
    textarea.parentElement = null
    fitTextareaHeight(textarea, 192, 77)
    expect(writes).toEqual(["height=auto", "measure", "height=60px"])
  })
})
