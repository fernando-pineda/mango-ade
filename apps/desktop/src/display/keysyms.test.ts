import { describe, expect, it } from "vitest"

import { keysymOf } from "./keysyms"

describe("keysyms", () => {
  it("maps Latin-1 to its code point and other text to the Unicode range", () => {
    expect(keysymOf({ key: "a", code: "KeyA" }, false)).toBe(0x61)
    expect(keysymOf({ key: "ñ", code: "Semicolon" }, false)).toBe(0xf1)
    expect(keysymOf({ key: "€", code: "KeyE" }, false)).toBe(0x10020ac)
  })

  it("sends Cmd as Control on macOS so copy and paste work in Linux Chrome", () => {
    expect(keysymOf({ key: "Meta", code: "MetaLeft" }, true)).toBe(0xffe3)
    expect(keysymOf({ key: "Meta", code: "MetaLeft" }, false)).toBe(0xffeb)
  })
})
