import { describe, expect, it } from "vitest"

import { keyActionOf, keysymOf } from "./keysyms"

const NONE = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

describe("keysyms", () => {
  it("maps Latin-1 to its code point and other text to the Unicode range", () => {
    expect(keysymOf({ key: "a", code: "KeyA" }, false)).toBe(0x61)
    expect(keysymOf({ key: "@", code: "Digit2" }, false)).toBe(0x40)
    expect(keysymOf({ key: "ñ", code: "Semicolon" }, false)).toBe(0xf1)
    expect(keysymOf({ key: "€", code: "KeyE" }, false)).toBe(0x10020ac)
  })

  it("sends Cmd as Control on macOS so copy and paste work in Linux Chrome", () => {
    expect(keysymOf({ key: "Meta", code: "MetaLeft" }, true)).toBe(0xffe3)
    expect(keysymOf({ key: "Meta", code: "MetaLeft" }, false)).toBe(0xffeb)
  })

  it("maps US Shift+2 @ as a key press and macOS Option @ layouts as composed text", () => {
    expect(keyActionOf({ ...NONE, key: "@", code: "Digit2", shiftKey: true }, true)).toEqual({
      kind: "key",
      keysym: 0x40,
    })
    expect(keyActionOf({ ...NONE, key: "@", code: "Digit2", altKey: true }, true)).toEqual({
      kind: "text",
      text: "@",
    })
    expect(keyActionOf({ ...NONE, key: "@", code: "KeyQ", altKey: true }, true)).toEqual({
      kind: "text",
      text: "@",
    })
    expect(keyActionOf({ ...NONE, key: "@", code: "KeyG", altKey: true }, true)).toEqual({
      kind: "text",
      text: "@",
    })
    expect(keyActionOf({ ...NONE, key: "€", code: "Digit2", altKey: true, shiftKey: true }, true)).toEqual({
      kind: "text",
      text: "€",
    })
  })

  it("maps AltGr composed @ as text while preserving normal Alt shortcuts on Linux", () => {
    expect(
      keyActionOf(
        { ...NONE, key: "@", code: "Digit2", altKey: true, getModifierState: () => true },
        false,
      ),
    ).toEqual({ kind: "text", text: "@" })
    expect(keyActionOf({ ...NONE, key: "@", code: "KeyQ", ctrlKey: true, altKey: true }, false)).toEqual({
      kind: "text",
      text: "@",
    })
    expect(keyActionOf({ ...NONE, key: "d", code: "KeyD", altKey: true }, false)).toEqual({
      kind: "key",
      keysym: 0x64,
    })
    expect(keyActionOf({ ...NONE, key: "ArrowLeft", code: "ArrowLeft", altKey: true }, true)).toEqual({
      kind: "key",
      keysym: 0xff51,
    })
  })

  it("recognizes Cmd+V on macOS and Ctrl+V on Linux as paste", () => {
    expect(keyActionOf({ ...NONE, key: "v", code: "KeyV", metaKey: true }, true)).toEqual({ kind: "paste" })
    expect(keyActionOf({ ...NONE, key: "V", code: "KeyV", metaKey: true, shiftKey: true }, true)).toEqual({
      kind: "paste",
    })
    expect(keyActionOf({ ...NONE, key: "v", code: "KeyV", ctrlKey: true }, false)).toEqual({ kind: "paste" })
    expect(keyActionOf({ ...NONE, key: "V", code: "KeyV", ctrlKey: true, shiftKey: true }, false)).toEqual({
      kind: "paste",
    })
    expect(keyActionOf({ ...NONE, key: "c", code: "KeyC", metaKey: true }, true)).toEqual({
      kind: "key",
      keysym: 0x63,
    })
  })

  it("ignores dead keys and IME composition placeholders", () => {
    expect(keyActionOf({ ...NONE, key: "Dead", code: "BracketLeft" }, true)).toBeNull()
    expect(keyActionOf({ ...NONE, key: "Process", code: "KeyA", isComposing: true }, true)).toBeNull()
  })
})
